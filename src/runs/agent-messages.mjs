import { SafetyError } from "../errors.mjs";
import { describeActionTools, toolCapabilities } from "../tools/registry.mjs";
import { createSubtreeEffectsQuery } from "./effects.mjs";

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

export function createAgentMessages(database, { gateTasks = true } = {}) {
  const byChild = database.prepare(`
    SELECT m.*, a.name AS senderName FROM agent_messages m
      JOIN runs p ON p.id=m.parent_run_id JOIN agents a ON a.id=p.agent_id
    WHERE m.child_run_id=?
  `);
  const byMessage = database.prepare(`
    SELECT m.*, r.state, r.outcome, r.resume_json, a.name AS receiverName FROM agent_messages m
      JOIN runs r ON r.id=m.child_run_id JOIN agents a ON a.id=r.agent_id
    WHERE m.id=? AND m.parent_run_id=?
  `);
  const subtreeEffects = createSubtreeEffectsQuery(database);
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
  const ancestor = database.prepare(`
    SELECT r.agent_id, m.parent_run_id FROM runs r LEFT JOIN agent_messages m ON m.child_run_id=r.id
    WHERE r.id=? AND r.owner_id=?
  `);
  const agentProfile = database.prepare(`
    SELECT a.id, a.name, a.config_json,
      (SELECT json_extract(t.spec_json, '$.mode') FROM triggers t
        WHERE t.agent_id = a.id AND t.kind = 'agent_aware' AND t.enabled = 1) AS awareMode
    FROM agents a WHERE a.id = ? AND a.owner_id = ? AND a.archived_at IS NULL
  `);
  const savedTools = database.prepare(`
    SELECT t.id, t.type, t.name, t.scope_json, t.permission
    FROM agent_tools a JOIN tool_instances t ON t.id = a.tool_instance_id AND t.owner_id = a.owner_id
    WHERE a.agent_id = ? AND a.owner_id = ? ORDER BY t.id
  `);
  const rootOf = (id) => byChild.get(id)?.root_run_id ?? id;
  const readWorkflow = database.prepare("SELECT web_access, file_changes FROM agent_message_workflows WHERE root_run_id=?");
  const writeWorkflow = database.prepare(`
    INSERT INTO agent_message_workflows(root_run_id, web_access, file_changes) VALUES(?,?,?)
    ON CONFLICT(root_run_id) DO UPDATE SET
      web_access=max(web_access, excluded.web_access), file_changes=max(file_changes, excluded.file_changes)
  `);

  function loadAgent(ownerId, agentId) {
    const row = agentProfile.get(agentId, ownerId);
    if (!row) return null;
    const tools = savedTools.all(agentId, ownerId).map(({ scope_json, ...tool }) => ({ ...tool, scope: JSON.parse(scope_json) }));
    return { id: row.id, name: row.name, awareMode: row.awareMode, config: JSON.parse(row.config_json), tools };
  }

  function chainOf(runId, ownerId) {
    const ancestors = [];
    let current = runId;
    for (let hops = 0; current && hops <= maxAgentMessageHops; hops++) {
      const member = ancestor.get(current, ownerId);
      if (!member) break;
      ancestors.push(member.agent_id);
      current = member.parent_run_id;
    }
    return ancestors;
  }

  function taskActions(ownerId, agentId, { excluded = [], maxHops = maxAgentMessageHops - 1 } = {}) {
    const start = loadAgent(ownerId, agentId);
    if (!start) return { canAct: false, direct: [], delegated: [] };
    const direct = describeActionTools(start.tools, { database, ownerId });
    const delegated = [];
    const seen = new Set([...excluded, agentId]);
    let level = [start];
    for (let depth = 0; depth < maxHops && level.length; depth++) {
      const next = [];
      for (const sender of level) {
        const targets = [
          ...(sender.config.teamIds ?? []),
          ...sender.tools.filter(({ type }) => type === "agent_message").map(({ scope }) => scope.agentId),
        ];
        for (const id of targets) {
          if (seen.has(id)) continue;
          seen.add(id);
          const target = loadAgent(ownerId, id);
          if (!target || !["task", "both"].includes(target.awareMode)) continue;
          delegated.push(...describeActionTools(target.tools, { database, ownerId }));
          next.push(target);
        }
      }
      level = next;
    }
    const uniqueDelegated = [...new Set(delegated)];
    return { canAct: direct.length > 0 || uniqueDelegated.length > 0, direct, delegated: uniqueDelegated };
  }

  function describeReceiver(ownerId, targetId, { runId } = {}) {
    const target = loadAgent(ownerId, targetId);
    if (!target) return null;
    const ancestors = runId ? chainOf(runId, ownerId) : [];
    const maxHops = Math.max(0, maxAgentMessageHops - Math.max(1, ancestors.length));
    const mode = target.awareMode;
    if (!mode) {
      return { name: target.name, accepts: "unavailable", actionsText: "Actions: unavailable (Agent Aware is off)." };
    }
    if (mode === "question" || ancestors.includes(targetId) || ancestors.length > maxAgentMessageHops) {
      return { name: target.name, accepts: mode === "question" ? "question" : "unavailable", actionsText: "Actions: none (questions only)." };
    }
    const actions = taskActions(ownerId, targetId, { excluded: ancestors, maxHops });
    if (!actions.canAct) {
      const accepts = mode === "both" ? "question" : "none";
      const note = mode === "both" ? "questions only" : "task delegation unavailable";
      return { name: target.name, accepts, actionsText: `Actions: none (${note}).` };
    }
    const parts = [
      ...(actions.direct.length ? [actions.direct.join(", ")] : []),
      ...(actions.delegated.length ? [`via team (${actions.delegated.join(", ")})`] : []),
    ];
    return { name: target.name, accepts: mode, actionsText: `Actions: ${parts.join("; ")}.` };
  }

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
    const ancestors = [];
    let current = parentId;
    for (let hops = 0; current; hops++) {
      if (hops >= maxAgentMessageHops) deny("This run has reached its agent message depth limit");
      const member = ancestor.get(current, sender.owner_id);
      if (!member || member.agent_id === recipient.id) deny("An agent message cannot revisit an agent in its current chain");
      ancestors.push(member.agent_id);
      current = member.parent_run_id;
    }

    if (gateTasks && request.mode === "task") {
      const actions = taskActions(sender.owner_id, recipient.id, {
        excluded: ancestors, maxHops: maxAgentMessageHops - ancestors.length,
      });
      if (!actions.canAct) {
        deny(`${recipient.name} has no action tools for a delegated task; use question mode instead`);
      }
    }

    const from = toolCapabilities(sender.tools);
    const to = toolCapabilities(messageTools(recipient.tools, request.mode));
    reserve(root, { web: from.web || to.web || webDerived, files: from.files || to.files });
    return root;
  }

  return {
    incoming: (childRunId) => byChild.get(childRunId),
    describeReceiver,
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
      const effects = row.mode === "task" ? subtreeEffects(row.child_run_id) : [];
      const fulfilled = effects.filter(({ status }) => status === "applied" || status === "verified");
      const outcome = row.outcome ?? (row.state === "done" ? (row.mode === "question" ? "answered" : "no_action") : null);
      const verified = row.mode === "question"
        ? row.state === "done"
        : outcome === "completed" && fulfilled.length > 0;
      const note = row.mode === "task" && !verified
        ? fulfilled.length > 0
          ? "Only some proposed changes were applied; check 'effects' before reporting completion."
          : "Receiver performed no actions. Any claim of changes in 'reply' is unverified."
        : undefined;
      return {
        runId: row.child_run_id, agentName: row.receiverName, state: row.state,
        outcome, effects, verified,
        ...(note && { note }),
        ...(reply ? { reply } : { error: "The receiving agent finished without a reply" }),
        ...(checkpoint.webDerived === true || row.input_web === 1 ? { source: "web" } : {}),
      };
    },
  };
}
