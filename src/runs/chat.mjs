import { createSubtreeEffectsQuery } from "./effects.mjs";

const terminal = new Set(["done", "failed", "killed"]);

export function createAgentChat(database) {
  const subtreeEffects = createSubtreeEffectsQuery(database);
  const turns = database.prepare(`
    SELECT r.id, r.state, r.outcome, r.task, r.error, r.resume_json, r.created_at, r.ended_at
    FROM agent_chat_turns c JOIN runs r ON r.id=c.run_id
    WHERE c.owner_id=? AND c.agent_id=?
    ORDER BY c.run_id DESC LIMIT ?
  `);
  const prior = database.prepare(`
    SELECT r.task, r.resume_json FROM agent_chat_turns c JOIN runs r ON r.id=c.run_id
    WHERE c.owner_id=? AND c.agent_id=? AND c.run_id<? AND r.state='done'
      AND json_extract(r.resume_json, '$.archiveSourceId') IS NULL
    ORDER BY c.run_id DESC LIMIT 4
  `);
  const delegated = database.prepare(`
    SELECT r.id, a.name, r.state, r.outcome, m.mode
    FROM agent_messages m JOIN runs r ON r.id=m.child_run_id JOIN agents a ON a.id=r.agent_id
    WHERE m.parent_run_id=? AND m.owner_id=? ORDER BY m.id
  `);
  const turn = database.prepare("SELECT 1 FROM agent_chat_turns WHERE run_id=?");
  const insert = database.prepare("INSERT INTO agent_chat_turns(run_id,owner_id,agent_id) VALUES(?,?,?)");
  const remindersFor = database.prepare(`
    SELECT t.id AS triggerId,t.enabled,json_extract(t.spec_json,'$.at') AS runAt,
      json_extract(t.spec_json,'$.reminder.task') AS task, source.state AS sourceState,
      r.id,r.state,r.resume_json,r.error,r.ended_at
    FROM triggers t JOIN runs source ON source.id=json_extract(t.spec_json,'$.reminder.sourceRunId')
    LEFT JOIN runs r ON r.trigger_id=t.id AND r.agent_id=t.agent_id AND r.owner_id=source.owner_id
    WHERE source.owner_id=? AND t.agent_id=? AND t.kind='once'
      AND coalesce(json_extract(t.spec_json,'$.reminder.rootRunId'),source.id)=?
    ORDER BY runAt,t.id
  `);

  function answer(row) {
    const saved = JSON.parse(row.resume_json);
    const last = saved.messages?.at(-1);
    return {
      reply: last?.role === "assistant" && !last.tool_calls?.length ? last.content : "",
      webDerived: saved.webDerived === true,
    };
  }

  function followUp(reminder) {
    const { id, triggerId, enabled, runAt, task, sourceState, state, error, ended_at } = reminder;
    const reply = state === "done" ? answer(reminder).reply : "";
    const pending = enabled && !["failed", "killed"].includes(sourceState);
    return { triggerId, runId: id, runAt, task, state: state ?? (pending ? "scheduled" : "cancelled"),
      reply, error, repliedAt: reply ? ended_at : null };
  }

  return {
    active(owner, agent) {
      const last = turns.get(owner, agent, 1);
      return last && !terminal.has(last.state);
    },
    insert(runId, owner, agent) { insert.run(runId, owner, agent); },
    history(owner, agent, runId, acceptsWeb = () => true) {
      if (!turn.get(runId)) return null;
      const history = prior.all(owner, agent, runId).reverse().flatMap((row) => {
        const { reply, webDerived } = answer(row);
        return reply ? [{
          webDerived,
          messages: [{ role: "user", content: row.task.slice(0, 1200) }, { role: "assistant", content: reply.slice(0, 1600) }],
        }] : [];
      });
      return history.some(({ webDerived }) => webDerived) && !acceptsWeb()
        ? history.filter(({ webDerived }) => !webDerived) : history;
    },
    list(owner, agent) {
      return turns.all(owner, agent, 40).reverse().map((row) => {
        const reply = row.state === "done" ? answer(row).reply : "";
        const reminders = remindersFor.all(owner, agent, row.id).map(followUp);
        return {
          id: row.id, state: row.state, outcome: row.outcome ?? null,
          message: row.task, error: row.error, reply,
          sentAt: row.created_at, repliedAt: reply ? row.ended_at : null,
          effects: subtreeEffects(row.id),
          delegations: delegated.all(row.id, owner),
          ...(reminders.length && { reminders, reminder: reminders[0] }),
        };
      });
    },
  };
}
