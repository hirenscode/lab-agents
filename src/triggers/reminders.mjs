import { SafetyError } from "../errors.mjs";

const defaultMinutes = 3;
const maxMinutes = 10_080;
const maxTask = 1200;
const maxTasks = 12;
export const reminderTool = { type: "function", function: {
  name: "self_reminder",
  description: "Queue a task for yourself to run later. Call again for distinct tasks. Schedule only work within your current assignment.",
  parameters: {
    type: "object", additionalProperties: false, required: ["task"], properties: {
    task: { type: "string", minLength: 1, maxLength: maxTask, description: "A concrete task with enough context to do the work." },
      delay_minutes: { type: "integer", minimum: 1, maximum: maxMinutes, description: "Delay in minutes. Defaults to 3." },
    },
  },
} };

export function createReminders(database, now) {
  const existing = database.prepare(`
    SELECT id, enabled, json_extract(spec_json,'$.at') AS runAt
    FROM triggers WHERE kind='once' AND agent_id=? AND json_extract(spec_json,'$.reminder.sourceRunId')=?
      AND json_extract(spec_json,'$.reminder.task')=?
      AND coalesce(json_extract(spec_json,'$.reminder.delayMinutes'),?)=?
  `);
  const chainCount = database.prepare(`
    SELECT count(*) AS count FROM triggers WHERE kind='once'
      AND coalesce(json_extract(spec_json,'$.reminder.rootRunId'),json_extract(spec_json,'$.reminder.sourceRunId'))=?
  `);
  const pendingCount = database.prepare(`
    SELECT count(*) AS count FROM triggers WHERE kind='once' AND agent_id=? AND enabled=1
      AND json_extract(spec_json,'$.reminder.sourceRunId') IS NOT NULL
  `);
  const add = database.prepare("INSERT INTO triggers(agent_id,kind,spec_json,next_run_at) VALUES(?,'once',?,?)");

  return {
    schedule(agentId, sourceRunId, rootRunId, args, emit) {
      const { task, delay_minutes: delay = defaultMinutes } = args ?? {};
      if (typeof task !== "string" || !task.trim() || task.length > maxTask || task.includes("\0")
          || !Number.isInteger(delay) || delay < 1 || delay > maxMinutes
          || Object.keys(args).some((key) => !["task", "delay_minutes"].includes(key))) {
        throw new SafetyError("invalid_reminder", "Provide a task and a delay of 1 to 10,080 minutes.");
      }
      database.exec("BEGIN IMMEDIATE");
      try {
        const description = task.trim();
        const prior = existing.get(agentId, sourceRunId, description, delay, delay);
        if (prior && !prior.enabled) throw new SafetyError("invalid_reminder", "That scheduled task was already cancelled or started.");
        if (!prior && (chainCount.get(rootRunId).count >= maxTasks || pendingCount.get(agentId).count >= maxTasks)) {
          throw new SafetyError("invalid_reminder", "The scheduled task limit has been reached.");
        }
        const runAt = prior?.runAt ?? new Date(now().getTime() + delay * 60_000).toISOString();
        const spec = { at: runAt, catchUp: "run_once", reminder: { sourceRunId, rootRunId, task: description, delayMinutes: delay } };
        const triggerId = prior?.id ?? Number(add.run(agentId, JSON.stringify(spec), runAt).lastInsertRowid);
        if (!prior) emit({ triggerId, runAt, task: description });
        database.exec("COMMIT");
        return { scheduled: true, triggerId, runAt };
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
