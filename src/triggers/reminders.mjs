import { SafetyError } from "../errors.mjs";

const defaultMinutes = 3;
const maxMinutes = 30;
const maxTask = 1200;
export const reminderTool = { type: "function", function: {
  name: "self_reminder",
  description: "Schedule one follow-up for yourself to continue this chat in a few minutes. Use only for unfinished work the user requested.",
  parameters: {
    type: "object", additionalProperties: false, required: ["task"], properties: {
      task: { type: "string", minLength: 1, maxLength: maxTask, description: "A concrete follow-up with enough context to do the work." },
      delay_minutes: { type: "integer", minimum: 1, maximum: maxMinutes, description: "Delay in minutes. Defaults to 3." },
    },
  },
} };

export function createReminders(database, now) {
  const existing = database.prepare(`
    SELECT id, enabled, json_extract(spec_json,'$.at') AS runAt
    FROM triggers WHERE kind='once' AND agent_id=? AND json_extract(spec_json,'$.reminder.sourceRunId')=?
  `);
  const add = database.prepare("INSERT INTO triggers(agent_id,kind,spec_json,next_run_at) VALUES(?,'once',?,?)");

  return {
    schedule(agentId, sourceRunId, args, emit) {
      const { task, delay_minutes: delay = defaultMinutes } = args ?? {};
      if (typeof task !== "string" || !task.trim() || task.length > maxTask || task.includes("\0")
          || !Number.isInteger(delay) || delay < 1 || delay > maxMinutes
          || Object.keys(args).some((key) => !["task", "delay_minutes"].includes(key))) {
        throw new SafetyError("invalid_reminder", "Provide a follow-up task and a delay of 1 to 30 minutes.");
      }
      database.exec("BEGIN IMMEDIATE");
      try {
        const prior = existing.get(agentId, sourceRunId);
        if (prior && !prior.enabled) throw new SafetyError("invalid_reminder", "This chat's follow-up has already been cancelled or started.");
        const runAt = prior?.runAt ?? new Date(now().getTime() + delay * 60_000).toISOString();
        const spec = { at: runAt, catchUp: "run_once", reminder: { sourceRunId, task: task.trim() } };
        const triggerId = prior?.id ?? Number(add.run(agentId, JSON.stringify(spec), runAt).lastInsertRowid);
        if (!prior) emit({ triggerId, runAt });
        database.exec("COMMIT");
        return { scheduled: true, triggerId, runAt };
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
