export const activeStates = new Set(["queued", "running", "waiting_for_brain", "waiting_for_agent", "awaiting_approval"]);
export const completedStates = new Set(["done", "failed", "killed"]);

export const runLabels = {
  queued: "Queued", running: "Running", waiting_for_brain: "Waiting for brain", waiting_for_agent: "Waiting for agent", awaiting_approval: "Needs approval",
  done: "Complete", failed: "Failed", killed: "Killed", scheduled: "Scheduled", idle: "Idle",
};

export const outcomeLabels = {
  completed: "Completed",
  proposed: "Proposed",
  awaiting_approval: "Awaiting approval",
  answered: "Answered",
  no_action: "No action taken",
  blocked: "Blocked",
  unverified_claim: "Unverified claim",
  partial: "Partial",
  failed: "Failed",
  skipped: "Skipped",
};

const effectTitles = {
  sqlite_create_table: "Created table",
  sqlite_drop_table: "Dropped table",
  sqlite_insert: "Inserted row in",
  sqlite_update: "Updated row",
  sqlite_delete: "Deleted row",
  file_create: "Created file",
  file_update: "Updated file",
  file_quarantine: "Quarantined",
  reminder_schedule: "Scheduled follow-up",
};

export function formatEffectReceipt(effect) {
  const verb = effectTitles[effect.kind] ?? (effect.kind.startsWith("personality_") ? "Updated" : effect.kind.replaceAll("_", " "));
  const base = effect.objectRef && effect.kind !== "reminder_schedule" ? `${verb} ${effect.objectRef}` : verb;
  const parts = [base];
  if (effect.approvalId) parts.push(`approval #${effect.approvalId}`);
  if (effect.status === "verified") parts.push("verified");
  return parts.join(", ");
}

export function chatOutcomeWarning(outcome) {
  if (outcome === "no_action") return "No action was taken — no database, file, or schedule changes were applied in this run.";
  if (outcome === "unverified_claim") return "Unverified claim — this reply claimed changes that no tool receipt confirmed.";
  if (outcome === "partial") return "Partial completion — some proposed changes were rejected or failed.";
  return "";
}

export const typeInfo = {
  datetime: ["DateTime", "System", "Current date and time in a time zone."],
  disk_status: ["Disk Status", "System", "Free and total space on the app's data volume."],
  file_reader: ["File Reader", "Files", "Reads text files within an allowed folder."],
  file_writer: ["File Writer", "Files", "Creates text files with approval. You can allow future updates to individual files the agent created."],
  sqlite_table_creator: ["SQLite Table Creator", "Data", "Proposes a new SQLite table with columns and constraints."],
  sqlite_table_dropper: ["SQLite Table Dropper", "Data", "Proposes permanently dropping a selected SQLite table."],
  sqlite_log: ["SQLite Log", "Data", "Reads a selected table and proposes inserts, updates, or deletes for approval."],
  sqlite_reader: ["SQLite Reader", "Data", "Reads, filters, and sorts rows in a selected SQLite table."],
  portfolio_close: ["Portfolio P/L", "Files", "Read closing prices and unrealized USD profit or loss from local holdings exports."],
  weather: ["Weather", "Web", "Current conditions and up to seven days of forecasts by city or postal code."],
  web_fetch: ["Web Fetch", "Web", "Reads pages on the hostnames you allow."],
  web_search: ["Web Search", "Web", "Finds public web pages and returns links and short excerpts."],
  dup_finder: ["Duplicate Finder", "Files", "Finds byte-identical files and reports scan progress."],
  file_mover: ["File Mover", "Files", "Proposes a move to quarantine for your approval."],
  agent_message: ["Agent Message", "System", "Ask another agent a question or delegate a task and receive its reply."],
  history_search: ["History Search", "System", "Finds entries in the agent's own run history."],
  personality_proposal: ["Personality Proposal", "System", "Proposes an edit to the agent's personality files."],
};

export const zones = Intl.supportedValuesOf?.("timeZone") ?? ["UTC"];
export const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
export const formatDate = (time) => time ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(time)) : "";
export function latestRun(runs, agentId) {
  const own = runs.filter((run) => run.agent_id === agentId);
  return own.find((run) => activeStates.has(run.state)) ?? own[0];
}

export function chatAgent(agents, selection) {
  if (selection) return agents.find(({ id }) => String(id) === selection);

  for (const role of ["executive assistant", "assistant"]) {
    const matches = agents.filter(({ name, config }) => [name, config?.description].some((label) =>
      label?.trim().toLowerCase().replace(/\s+/g, " ") === role));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return undefined;
  }
}

export function agentAwareTrigger(triggers = []) {
  return triggers.find(({ kind }) => kind === "agent_aware");
}

export function triggerLabel(trigger) {
  if (!trigger || !trigger.enabled || trigger.kind === "manual") return "Manual only";
  if (trigger.kind === "agent_aware") return "Agent Aware";
  const spec = trigger.spec;
  if (trigger.kind === "once") return formatDate(spec.at);
  if (trigger.kind === "interval") return `Every ${spec.minutes} min`;
  if (trigger.kind === "schedule") return `${spec.days?.length === 7 ? "Daily" : "Scheduled"} at ${spec.time}`;
  return "When a file appears";
}

export function makeTrigger(kind, form) {
  const catchUp = form.catchUp;
  switch (kind) {
    case "once": return { kind, spec: { at: new Date(form.once).toISOString(), catchUp } };
    case "interval": return { kind, spec: { minutes: Number(form.minutes), catchUp } };
    case "schedule": return { kind, spec: { time: form.time, timeZone: form.timeZone, days: form.days, catchUp } };
    case "file_appears": return { kind, spec: { mountId: form.mountId, folder: form.folder, catchUp } };
    default: return { kind: "manual", spec: { catchUp } };
  }
}
