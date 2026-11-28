import { SafetyError } from "../errors.mjs";
import { toolCapabilities } from "../tools/registry.mjs";

export const maxAgentMessageHops = 4;
const maxMessages = 12;
export const agentMessageError = "agent_message_denied";

function deny(message) {
  throw new SafetyError(agentMessageError, message);
}

export function receivingAgent(database, ownerId, agentId, mode) {
  const row = database.prepare(`
    SELECT agents.id, agents.name, triggers.id AS triggerId, triggers.spec_json AS spec
    FROM agents JOIN triggers ON triggers.agent_id = agents.id
    WHERE agents.owner_id = ? AND agents.id = ? AND agents.archived_at IS NULL
      AND triggers.kind = 'agent_aware' AND triggers.enabled = 1
  `).get(ownerId, agentId);
  if (!row) deny("The receiving agent is unavailable or has Agent Aware turned off");
  const allowed = JSON.parse(row.spec).mode;
  if (!["question", "task", "both"].includes(allowed) || (mode && allowed !== "both" && allowed !== mode)) {
    deny("The receiving agent does not accept that kind of message");
  }
  return row;
}

export function messageTools(tools, mode) {
  return mode === "question" ? tools.filter(({ permission }) => permission === "read") : tools;
}

function responseText(state, checkpoint) {
  const last = checkpoint.messages?.at(-1);
  return state === "done" && last?.role === "assistant" && !last.tool_calls?.length
    ? last.content?.slice(0, 1600) ?? "" : "";
}

export function createAgentMessages(database) {
  const byChild = database.prepare(`
    SELECT m.*, a.name AS senderName FROM agent_messages m
      JOIN runs p ON p.id=m.parent_run_id JOIN agents a ON a.id=p.agent_id
    WHERE m.child_run_id=?
  `);
  const byMessage = database.prepare(`
    SELECT m.*, r.state, r.resume_json, a.name AS receiverName FROM agent_messages m
      JOIN runs r ON r.id=m.child_run_id JOIN agents a ON a.id=r.agent_id
    WHERE m.id=? AND m.parent_run_id=?
  `);
  const exchanges = database.prepare(`
    SELECT m.id, m.mode, p.id AS senderRunId, a.name AS senderName,
      r.id AS receiverRunId, b.name AS receiverName, r.task AS message, r.state, r.resume_json
    FROM agent_messages m
      JOIN runs p ON p.id=m.parent_run_id JOIN agents a ON a.id=p.agent_id
      JOIN runs r ON r.id=m.child_run_id JOIN agents b ON b.id=r.agent_id
    WHERE m.owner_id=? AND (m.parent_run_id=? OR m.child_run_id=?)
    ORDER BY m.id
  `);
  const recent = database.prepare(`
    SELECT m.id, m.mode, p.id AS senderRunId, sender.id AS senderId, sender.name AS senderName,
      r.id AS receiverRunId, receiver.id AS receiverId, receiver.name AS receiverName,
      COALESCE(json_extract(sender.config_json, '$.description'), '') AS senderDescription,
      COALESCE(json_extract(receiver.config_json, '$.description'), '') AS receiverDescription,
      r.created_at AS sentAt, r.state
    FROM agent_messages m
      JOIN runs p ON p.id=m.parent_run_id JOIN agents sender ON sender.id=p.agent_id
      JOIN runs r ON r.id=m.child_run_id JOIN agents receiver ON receiver.id=r.agent_id
    WHERE m.owner_id=? ORDER BY m.id DESC LIMIT 40
  `);
  const childState = database.prepare(`
    SELECT r.state FROM agent_messages m JOIN runs r ON r.id=m.child_run_id
    WHERE m.id=? AND m.parent_run_id=?
  `);
  const rootOf = (id) => byChild.get(id)?.root_run_id ?? id;
  const readWorkflow = database.prepare("SELECT web_access, file_changes FROM agent_message_workflows WHERE root_run_id=?");
  const writeWorkflow = database.prepare(`
    INSERT INTO agent_message_workflows(root_run_id, web_access, file_changes) VALUES(?,?,?)
    ON CONFLICT(root_run_id) DO UPDATE SET
      web_access=max(web_access, excluded.web_access), file_changes=max(file_changes, excluded.file_changes)
  `);

  function reserve(root, capabilities, requireExisting = false) {
    const existing = readWorkflow.get(root);
    if (requireExisting && !existing) return;
    const web = Number(Boolean(capabilities.web || existing?.web_access));
    const files = Number(Boolean(capabilities.files || existing?.file_changes));
    if (web && files) deny("An agent message cannot combine web access with file-changing tools in the same chain");
    if (web !== existing?.web_access || files !== existing?.file_changes) writeWorkflow.run(root, web, files);
  }

  function prepare(parentId, sender, recipient, request, webDerived) {
    const incoming = byChild.get(parentId);
    if (incoming?.mode === "question" && request.mode === "task") {
      deny("A question cannot start a delegated task");
    }
    if (!["question", "task"].includes(request.mode)) deny("Choose a supported kind of agent message");
    const root = incoming?.root_run_id ?? parentId;
    const { count } = database.prepare("SELECT count(*) AS count FROM agent_messages WHERE root_run_id=?").get(root);
    if (count >= maxMessages) deny("This run has reached its agent message limit");
    const ancestor = database.prepare(`
      SELECT r.agent_id, m.parent_run_id FROM runs r LEFT JOIN agent_messages m ON m.child_run_id=r.id
      WHERE r.id=? AND r.owner_id=?
    `);
    let current = parentId;
    for (let hops = 0; current; hops++) {
      if (hops >= maxAgentMessageHops) deny("This run has reached its agent message depth limit");
      const member = ancestor.get(current, sender.owner_id);
      if (!member || member.agent_id === recipient.id) deny("An agent message cannot revisit an agent in its current chain");
      current = member.parent_run_id;
    }

    const from = toolCapabilities(sender.tools);
    const to = toolCapabilities(messageTools(recipient.tools, request.mode));
    reserve(root, { web: from.web || to.web || webDerived, files: from.files || to.files });
    return root;
  }

  return {
    incoming: (childRunId) => byChild.get(childRunId),
    recent: (ownerId) => recent.all(ownerId),
    conversation(ownerId, runId) {
      return exchanges.all(ownerId, runId, runId).map(({ resume_json, ...exchange }) => ({
        ...exchange,
        reply: exchange.state === "done" ? responseText(exchange.state, JSON.parse(resume_json)) : "",
      }));
    },
    children(parentRunId) {
      return database.prepare("SELECT child_run_id AS id FROM agent_messages WHERE parent_run_id=? ORDER BY id").all(parentRunId);
    },
    reserveRun(id, tools, webDerived) {
      const access = toolCapabilities(tools);
      reserve(rootOf(id), { ...access, web: access.web || webDerived }, true);
    },
    reserveFollowUp(id, sourceRunId, webDerived) {
      const previous = readWorkflow.get(rootOf(sourceRunId));
      reserve(id, { web: webDerived || previous?.web_access, files: previous?.file_changes });
    },
    prepare,
    insert(owner, root, parent, child, mode, inputWeb) {
      const row = database.prepare(`
        INSERT INTO agent_messages(owner_id,root_run_id,parent_run_id,child_run_id,mode,input_web)
        VALUES(?,?,?,?,?,?)
      `).run(owner, root, parent, child, mode, Number(Boolean(inputWeb)));
      return Number(row.lastInsertRowid);
    },
    state(id, parent) {
      return Number.isSafeInteger(id) ? childState.get(id, parent)?.state : undefined;
    },
    reply(id, parent) {
      const row = byMessage.get(id, parent);
      if (!row) deny("The agent message is no longer available");
      const checkpoint = JSON.parse(row.resume_json);
      const reply = responseText(row.state, checkpoint);
      return {
        runId: row.child_run_id, agentName: row.receiverName, state: row.state,
        ...(reply ? { reply } : { error: "The receiving agent finished without a reply" }),
        ...(checkpoint.webDerived === true || row.input_web === 1 ? { source: "web" } : {}),
      };
    },
  };
}
