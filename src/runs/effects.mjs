const fulfilledStatuses = new Set(["applied", "verified"]);
const pendingStatuses = new Set(["proposed", "approved"]);
const questionLead = /^\s*(?:how|what|why|when|where|who|which|explain|describe|show|list|read|find|check|search|tell\s+me)\b/i;
const actionRequest = /\b(?:create|make|build|add|insert|log|record|update|edit|modify|rename|write|save|delete|remove|drop|move|quarantine|schedule|remind)\b/i;

export function proposalMetadata(proposal = {}) {
  switch (proposal.kind) {
    case "sqlite_create_table":
      return { kind: "sqlite_create_table", objectType: "sqlite_table", objectRef: proposal.schema?.name ?? "" };
    case "sqlite_drop_table":
      return { kind: "sqlite_drop_table", objectType: "sqlite_table", objectRef: proposal.tableName ?? "" };
    case "sqlite_change_row":
      return {
        kind: `sqlite_${proposal.operation}`,
        objectType: "sqlite_row",
        objectRef: proposal.rowId ? `${proposal.tableName}#${proposal.rowId}` : (proposal.tableName ?? ""),
      };
    case "file_write":
      return {
        kind: proposal.previous ? "file_update" : "file_create",
        objectType: "file",
        objectRef: [proposal.scope?.mountId, proposal.scope?.folder, proposal.path].filter(Boolean).join("/"),
      };
    case "quarantine":
      return {
        kind: "file_quarantine",
        objectType: "file",
        objectRef: [proposal.scope?.mountId, proposal.source ?? proposal.path].filter(Boolean).join("/"),
      };
    case "personality":
      return { kind: `personality_${proposal.name}`, objectType: "personality_file", objectRef: `${proposal.name}.md` };
    default:
      return { kind: String(proposal.kind || "proposal"), objectType: "resource", objectRef: "" };
  }
}

function parseArgs(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw); } catch { return {}; }
}

export function createSubtreeEffectsQuery(database) {
  const query = database.prepare(`
    WITH RECURSIVE tree(id) AS (
      VALUES(?)
      UNION ALL
      SELECT m.child_run_id FROM agent_messages m JOIN tree t ON m.parent_run_id = t.id WHERE m.mode = 'task'
    )
    SELECT e.id, e.run_id AS runId, e.approval_id AS approvalId, e.kind,
      e.object_type AS objectType, e.object_ref AS objectRef, e.status
    FROM run_effects e JOIN tree t ON e.run_id = t.id
    ORDER BY e.id
  `);
  return (runId) => query.all(runId);
}

export function createRunEffects(database, now = () => new Date()) {
  const insertEffect = database.prepare(`
    INSERT INTO run_effects(run_id,approval_id,tool_instance_id,kind,object_type,object_ref,status,created_at,updated_at,detail_json)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(approval_id) WHERE approval_id IS NOT NULL DO UPDATE SET
      status=excluded.status, updated_at=excluded.updated_at, detail_json=excluded.detail_json
  `);
  const updateByApproval = database.prepare(`
    UPDATE run_effects SET status=?, updated_at=?,
      verified_at=CASE WHEN ?='verified' THEN ? ELSE verified_at END,
      detail_json=COALESCE(?, detail_json)
    WHERE approval_id=?
  `);
  const listByRun = database.prepare(`
    SELECT id, run_id AS runId, approval_id AS approvalId, tool_instance_id AS toolInstanceId,
      kind, object_type AS objectType, object_ref AS objectRef, status,
      created_at AS createdAt, updated_at AS updatedAt, verified_at AS verifiedAt, detail_json
    FROM run_effects WHERE run_id=? ORDER BY id
  `);
  const cancelReminders = database.prepare(`
    UPDATE run_effects SET status='rejected', updated_at=?
    WHERE run_id=? AND kind='reminder_schedule' AND status IN ('applied','verified')
      AND EXISTS (
        SELECT 1 FROM triggers t WHERE t.id = CAST(json_extract(run_effects.detail_json,'$.triggerId') AS INTEGER)
          AND t.enabled = 0 AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.trigger_id = t.id)
      )
  `);
  const readRun = database.prepare("SELECT agent_id, owner_id, task, resume_json FROM runs WHERE id=?");
  const incomingMode = database.prepare("SELECT mode FROM agent_messages WHERE child_run_id=?");
  const isChatTurn = database.prepare("SELECT 1 FROM agent_chat_turns WHERE run_id=?");
  const childTasks = database.prepare(`
    SELECT r.state, r.outcome FROM agent_messages m JOIN runs r ON r.id=m.child_run_id
    WHERE m.parent_run_id=? AND m.mode='task'
  `);
  const agentActionTools = database.prepare(`
    SELECT t.id FROM agent_tools a JOIN tool_instances t ON t.id=a.tool_instance_id AND t.owner_id=a.owner_id
    WHERE a.agent_id=? AND a.owner_id=? AND t.permission != 'read'
  `);

  function isActionOriented(runId, children) {
    const incoming = incomingMode.get(runId);
    if (incoming?.mode === "question") return false;
    if (incoming?.mode === "task" || children.length > 0) return true;
    const row = readRun.get(runId);
    if (!row) return false;
    const saved = JSON.parse(row.resume_json || "{}");
    if (saved.followUp) return true;
    const actionIds = new Set(agentActionTools.all(row.agent_id, row.owner_id).map(({ id }) => `tool_${id}`));
    let totalCalls = 0;
    for (const message of saved.messages ?? []) {
      for (const item of message.tool_calls ?? []) {
        totalCalls++;
        const fn = item?.function;
        if (actionIds.has(fn?.name)) return true;
        if (parseArgs(fn?.arguments).mode === "task") return true;
      }
    }
    if (!isChatTurn.get(runId)) return actionIds.size > 0;
    if (totalCalls > 0) return false;
    return !questionLead.test(row.task) && actionRequest.test(row.task);
  }

  return {
    propose(runId, approvalId, proposal) {
      const ts = now().toISOString();
      const { kind, objectType, objectRef } = proposalMetadata(proposal);
      const toolId = Number.isSafeInteger(proposal?.toolInstanceId) ? proposal.toolInstanceId : null;
      insertEffect.run(runId, approvalId, toolId, kind, objectType, objectRef, "proposed", ts, ts, "{}");
    },
    setApprovalStatus(approvalId, status, detail) {
      const ts = now().toISOString();
      updateByApproval.run(status, ts, status, ts, detail ? JSON.stringify(detail) : null, approvalId);
    },
    recordReminder(runId, { triggerId, runAt, task }) {
      const ts = now().toISOString();
      insertEffect.run(runId, null, null, "reminder_schedule", "trigger", `trigger#${triggerId}`,
        "applied", ts, ts, JSON.stringify({ triggerId, runAt, task }));
    },
    cancelUnstartedReminders(runId) {
      cancelReminders.run(now().toISOString(), runId);
    },
    list(runId) {
      return listByRun.all(runId).map(({ detail_json, ...effect }) => ({ ...effect, detail: JSON.parse(detail_json) }));
    },
    computeOutcome(runId, { nextState, skipped = false } = {}) {
      if (nextState === "awaiting_approval") return "awaiting_approval";
      if (nextState === "failed") return "failed";
      const effects = listByRun.all(runId);
      const children = childTasks.all(runId);
      let fulfilled = effects.filter(({ status }) => fulfilledStatuses.has(status)).length;
      let pending = effects.filter(({ status }) => pendingStatuses.has(status)).length;
      let failed = effects.filter(({ status }) => status === "failed").length;
      let rejected = effects.filter(({ status }) => status === "rejected").length;
      for (const child of children) {
        if (child.outcome === "completed") fulfilled++;
        else if (child.outcome === "partial") { fulfilled++; rejected++; }
        else if (child.outcome === "failed" || child.state === "failed") failed++;
        else if (child.outcome === "proposed" || child.outcome === "awaiting_approval") pending++;
      }
      if (nextState === "killed") return fulfilled > 0 ? "partial" : null;
      if (nextState !== "done") return null;
      if (skipped) return "skipped";
      if (pending > 0) return "proposed";
      if (fulfilled > 0 && (failed > 0 || rejected > 0)) return "partial";
      if (fulfilled > 0) return "completed";
      if (failed > 0) return "failed";
      if (rejected > 0) return "no_action";
      return isActionOriented(runId, children) ? "no_action" : "answered";
    },
  };
}
