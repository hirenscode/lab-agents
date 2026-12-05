import { agentArchiveFormat, agentArchiveLimit } from "../agent-archive-format.mjs";
import { SafetyError } from "../errors.mjs";

const terminal = new Set(["done", "failed", "killed"]);
const states = new Set([...terminal, "queued", "running", "waiting_for_brain", "waiting_for_agent", "awaiting_approval"]);
const outcomes = new Set(["completed", "proposed", "awaiting_approval", "answered", "no_action", "blocked", "unverified_claim", "partial", "failed", "skipped"]);
const eventKinds = new Set([...states, "delta", "tool_call", "progress", "agent_message", "agent_received", "agent_reply",
  "agent_message_denied", "file_updated_automatically", "weather_data", "web_search_data", "reminder_scheduled"]);
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const timestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));
const id = (value) => Number.isSafeInteger(value) && value > 0;
const counter = (value) => Number.isSafeInteger(value) && value >= 0;
const optionalText = (value) => value === null || typeof value === "string";
const optionalDate = (value) => value === null || timestamp(value);

function invalid(message) {
  throw new SafetyError("invalid_archive", message);
}

function tooLarge() {
  throw new SafetyError("archive_too_large", "This agent's archive exceeds the 32 MiB transfer limit.");
}

const textFields = ["text", "result", "tool", "phase", "agentName", "mode", "state", "outcome", "error", "model"];
function validateRun(run) {
  if (!object(run) || !terminal.has(run.state) || !id(run.sourceId) || !counter(run.step)
      || (run.outcome != null && !outcomes.has(run.outcome))
      || typeof run.task !== "string" || run.task.length > 4000
      || !optionalText(run.error) || typeof run.chat !== "boolean"
      || typeof run.reply !== "string" || run.reply.length > 8000
      || !optionalDate(run.createdAt) || !optionalDate(run.startedAt) || !optionalDate(run.endedAt)
      || !object(run.tokens) || !Object.values(run.tokens).every(counter) || !Array.isArray(run.events)) {
    invalid("The archive contains an invalid historical run.");
  }
  for (const event of run.events) {
    if (!object(event) || !timestamp(event.ts) || !eventKinds.has(event.kind) || !object(event.payload)
        || textFields.some((key) => Object.hasOwn(event.payload, key) && !optionalText(event.payload[key]))
        || ["runId", "approvalId", "position", "scanned", "hashed"].some((key) => event.payload[key] != null && !counter(event.payload[key]))
        || (event.payload.state != null && !states.has(event.payload.state))) {
      invalid("The archive contains an invalid run log event.");
    }
  }
}

function settings(input) {
  if (!object(input)) invalid("The archive is missing the agent's settings.");
  const { name, description, task, model, ifUnavailable, energy } = input;
  if (typeof name !== "string" || typeof task !== "string" || typeof description !== "string") {
    invalid("The archive must include the agent's name, description, and task.");
  }
  return { name, description, task, model, ifUnavailable, energy };
}

function transaction(database, action, mode = "IMMEDIATE") {
  database.exec(mode === "IMMEDIATE" ? "BEGIN IMMEDIATE" : "BEGIN");
  try {
    const result = action();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function exportAgent({ database, agents, personality, user }, agentId) {
  return transaction(database, () => {
    const agent = agents.get(user.id, agentId);
    const { name, config } = agent;
    const archive = {
      format: agentArchiveFormat, version: 1, agent: settings({ ...config, name, description: config.description ?? "" }),
      ...personality.snapshot(agent), runs: [],
    };
    let remaining = agentArchiveLimit - Buffer.byteLength(JSON.stringify(archive));
    function include(entry) {
      remaining -= 1 + Buffer.byteLength(JSON.stringify(entry));
      if (remaining < 0) tooLarge();
    }
    if (remaining < 0) tooLarge();
    const events = database.prepare("SELECT ts,kind,payload_json FROM run_events WHERE run_id=? ORDER BY id");
    const rows = database.prepare(`
      SELECT r.*, c.run_id IS NOT NULL AS is_chat
      FROM runs r LEFT JOIN agent_chat_turns c ON c.run_id=r.id
      WHERE r.agent_id=? AND r.owner_id=? AND r.state IN ('done','failed','killed') ORDER BY r.id
    `);
    for (const row of rows.iterate(agentId, user.id)) {
      const saved = JSON.parse(row.resume_json);
      const message = saved.messages?.at(-1);
      const run = {
        sourceId: saved.archiveSourceId ?? row.id, state: row.state, outcome: row.outcome ?? null,
        task: row.task, step: row.step, error: row.error,
        createdAt: row.created_at, startedAt: row.started_at, endedAt: row.ended_at, tokens: JSON.parse(row.tokens_json),
        chat: Boolean(row.is_chat), reply: row.state === "done" && message?.role === "assistant" && !message.tool_calls?.length
          ? message.content : "",
        events: [],
      };
      include(run);
      for (const { payload_json, ...entry } of events.iterate(row.id)) {
        const event = { ...entry, payload: JSON.parse(payload_json) };
        include(event);
        run.events.push(event);
      }
      archive.runs.push(run);
    }
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "agent";
    return { json: JSON.stringify(archive), filename: `${slug}-${agentId}.lab-agent.json` };
  }, "read");
}

function installRuns(database, agent, runs) {
  const insertRun = database.prepare(`
    INSERT INTO runs(agent_id,owner_id,state,outcome,task,step,error,created_at,started_at,ended_at,tokens_json,resume_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const insertEvent = database.prepare("INSERT INTO run_events(run_id,ts,kind,payload_json) VALUES(?,?,?,?)");
  const insertChat = database.prepare("INSERT INTO agent_chat_turns(run_id,owner_id,agent_id) VALUES(?,?,?)");
  for (const run of runs) {
    const saved = { archiveSourceId: run.sourceId, ...(run.reply && { messages: [{ role: "assistant", content: run.reply }] }) };
    const result = insertRun.run(agent.id, agent.owner_id, run.state, run.outcome ?? null, run.task, run.step, run.error,
      run.createdAt, run.startedAt, run.endedAt, JSON.stringify(run.tokens), JSON.stringify(saved));
    for (const event of run.events) insertEvent.run(result.lastInsertRowid, event.ts, event.kind, JSON.stringify(event.payload));
    if (run.chat) insertChat.run(result.lastInsertRowid, agent.owner_id, agent.id);
  }
}

export function importAgent({ database, agents, personality, user }, input) {
  if (!object(input) || input.format !== agentArchiveFormat || input.version !== 1 || !Array.isArray(input.runs)) {
    invalid("Choose a supported Lab Agents archive.");
  }
  const config = settings(input.agent);
  for (const run of input.runs) validateRun(run);
  // Keep the ID reserved and the agent hidden until both its files and history are ready.
  const agent = transaction(database, () => {
    const created = agents.save(user.id, config, undefined, { transaction: false });
    agents.archive(user.id, created.id);
    return created;
  });
  let removeFiles;
  try {
    removeFiles = personality.installSnapshot(agent, input.files, input.revisions);
    transaction(database, () => {
      installRuns(database, agent, input.runs);
      database.prepare("UPDATE agents SET archived_at=NULL WHERE id=? AND owner_id=?").run(agent.id, user.id);
    });
  } catch (error) {
    removeFiles?.();
    if (error.code !== "file_conflict") {
      database.prepare("DELETE FROM agents WHERE id=? AND owner_id=? AND archived_at IS NOT NULL").run(agent.id, user.id);
    }
    throw error;
  }
  return agents.get(user.id, agent.id);
}
