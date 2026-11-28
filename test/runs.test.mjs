import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/db/database.mjs";
import { createPathGuard } from "../src/safety/path-guard.mjs";
import { createToolRegistry } from "../src/tools/registry.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { trimMessages } from "../src/runs/energy.mjs";
import { streamRunEvents } from "../src/runs/sse.mjs";
import { createTriggerService } from "../src/triggers/service.mjs";
import { fakeClock } from "../test-support/fake-clock.mjs";
import { waitFor } from "../test-support/wait.mjs";

const answer = (content, tool_calls) => ({ message: { content, tool_calls }, usage: { prompt: 4, output: 2 } });
const call = (id, args = {}) => ({ function: { name: `tool_${id}`, arguments: args } });

function fixture(t, { type, script, energy, toolOverride, now } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "lab-runs-"));
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO users(id,dsm_username,role,created_at) VALUES(1,'one','user','now'),(2,'two','user','now')");
  db.prepare("INSERT INTO agents(id,owner_id,name,config_json,created_at) VALUES(10,1,'Agent',?,'now')")
    .run(JSON.stringify({ task: "Do the work", energy }));
  if (type) {
    const fileChange = type === "file_mover" || type === "file_writer";
    db.prepare("INSERT INTO tool_instances(id,owner_id,type,name,scope_json,permission,created_at) VALUES(12,1,?,'Tool',?,?,'now')")
      .run(type, fileChange ? '{"mountId":"files"}' : "{}", fileChange ? "propose" : "read");
    db.exec("INSERT INTO agent_tools(agent_id,tool_instance_id,owner_id) VALUES(10,12,1)");
  }
  const pathGuard = createPathGuard([{ id: "files", directory: folder, mode: "write" }]);
  const tools = createToolRegistry({ pathGuard, dataDir: folder });
  if (toolOverride) tools.run = toolOverride;
  let online = true;
  const observed = [];
  db.exec("INSERT INTO brains(id,name,url,priority) VALUES(1,'Fake','http://127.0.0.1:11434',1)");
  const brain = { id: 1 };
  const brains = { async select() {
    return online ? { brain, model: "fake", client: { async chat(input) {
      observed.push(input.messages);
      return script ? script(input, observed.length) : answer("finished");
    } } } : null;
  } };
  const engine = createRunEngine(db, { brains, tools, pathGuard, now });
  t.after(async () => { await engine.close(); db.close(); rmSync(folder, { recursive: true, force: true }); });
  return { engine, db, folder, pathGuard, observed, online: (value) => { online = value; },
    state: (id, name) => waitFor(() => { const run = engine.get(1, id); return run.state === name && run; }),
  };
}

const selfRemind = (task, delay_minutes) => ({ function: { name: "self_reminder", arguments: { task, delay_minutes } } });

test("a chat queues distinct tasks in time order and shows a chained follow-up on the original turn", async (t) => {
  const clock = fakeClock();
  const { engine, db, pathGuard, state } = fixture(t, { type: "datetime", now: clock.now, script(input, step) {
    const hasReminder = input.tools.some(({ function: fn }) => fn.name === "self_reminder");
    assert.equal(hasReminder, true);
    if (step === 1) {
      assert.match(input.messages[0].content, /schedule it before promising/);
      return answer("", [selfRemind("Retry the bookkeeper"), selfRemind("Check the ledger", 1), selfRemind("Check the ledger", 1)]);
    }
    if (step === 2) return answer("Two tasks are scheduled.");
    assert.match(input.messages[0].content, /This is a scheduled task/);
    if (input.messages.at(-1).content === "Check the ledger") return answer("", [selfRemind("Verify the ledger again", 2)]);
    if (input.messages.at(-1).role === "tool") return answer("The ledger was checked.");
    return answer("The queued work completed.");
  } });
  let triggers = createTriggerService(db, { engine, pathGuard, now: clock.now });
  const { id } = engine.sendChat(1, 10, "Please ask the bookkeeper.");
  await state(id, "done");
  const { reminders } = engine.chat(1, 10)[0];
  assert.deepEqual(reminders.map(({ task, runAt, state }) => [task, runAt, state]), [
    ["Check the ledger", "2026-01-01T00:01:00.000Z", "scheduled"],
    ["Retry the bookkeeper", "2026-01-01T00:03:00.000Z", "scheduled"],
  ]);
  assert.equal(triggers.list(1, 10).length, 2);
  assert.equal(engine.events(1, id).filter(({ kind }) => kind === "reminder_scheduled").length, 2);
  clock.advance(59_000);
  await triggers.tick();
  assert.equal(engine.list(1).length, 1);
  await triggers.close();
  triggers = createTriggerService(db, { engine, pathGuard, now: clock.now });
  clock.advance(121_000);
  await triggers.tick();
  assert.equal(engine.list(1).length, 2);
  const [earlier, later] = engine.chat(1, 10)[0].reminders;
  assert.equal(earlier.task, "Check the ledger");
  assert.equal(later.runId, null);
  await state(earlier.runId, "done");
  await triggers.tick();
  const retry = engine.chat(1, 10)[0].reminders[1];
  await state(retry.runId, "done");
  clock.advance(120_000);
  await triggers.tick();
  const chained = engine.chat(1, 10)[0].reminders[2];
  await state(chained.runId, "done");
  assert.equal(engine.chat(1, 10).length, 1);
  assert.deepEqual(engine.chat(1, 10)[0].reminders.map(({ reply }) => reply),
    ["The ledger was checked.", "The queued work completed.", "The queued work completed."]);
  assert.equal(engine.list(1).length, 4);
  await triggers.close();
});

test("a normal run can queue its own work up to the task limit", async (t) => {
  const { engine, db, state, observed } = fixture(t, { type: "datetime", script(_input, step) {
    if (step === 1) return answer("", Array.from({ length: 8 }, (_, i) => selfRemind(`Task ${i}`, i + 1)));
    if (step === 2) return answer("", Array.from({ length: 5 }, (_, i) => selfRemind(`Later task ${i}`, 10_080)));
    return answer("Queued work.");
  } });
  const run = engine.spawn(1, 10);
  await state(run.id, "done");
  assert.equal(db.prepare("SELECT count(*) AS count FROM triggers").get().count, 12);
  assert.match(JSON.parse(observed[2].at(-1).content).error, /task limit/);
  assert.equal(engine.events(1, run.id).filter(({ kind }) => kind === "reminder_scheduled").length, 12);
});

test("cancelling a pending follow-up preserves its status and prevents it from running", async (t) => {
  const clock = fakeClock();
  const { engine, db, pathGuard, state } = fixture(t, { type: "datetime", now: clock.now,
    script: (_input, step) => step === 1 ? answer("", [selfRemind("Retry later", 1)]) : answer("Scheduled.") });
  const triggers = createTriggerService(db, { engine, pathGuard, now: clock.now });
  const { id } = engine.sendChat(1, 10, "Retry if needed.");
  await state(id, "done");
  const { triggerId } = engine.chat(1, 10)[0].reminder;
  assert.throws(() => triggers.remove(2, 10, triggerId), { code: "not_found" });
  assert.throws(() => triggers.save(1, 10, { kind: "manual" }, triggerId), { code: "invalid_trigger" });
  triggers.remove(1, 10, triggerId);
  clock.advance(180_000);
  await triggers.tick();
  assert.equal(engine.chat(1, 10)[0].reminder.state, "cancelled");
  assert.equal(engine.list(1).length, 1);
  await triggers.close();
});

test("a follow-up inherits web provenance even after the original agent's tools change", async (t) => {
  const clock = fakeClock();
  const { engine, db, pathGuard, state } = fixture(t, { type: "web_search", now: clock.now,
    script: (_input, step) => step === 1 ? answer("", [call(12, { query: "public info" }), selfRemind("Check again", 1)]) : answer("Scheduled."),
    toolOverride: async () => ({ source: "web" }) });
  const triggers = createTriggerService(db, { engine, pathGuard, now: clock.now });
  const { id } = engine.sendChat(1, 10, "Look up public information.");
  await state(id, "done");
  db.exec(`UPDATE tool_instances SET type='file_writer', permission='propose', scope_json='{"mountId":"files"}' WHERE id=12`);
  clock.advance(60_000);
  await triggers.tick();
  const { runId } = engine.chat(1, 10)[0].reminder;
  assert.match((await state(runId, "failed")).error, /cannot combine web access with file-changing tools/);
  await triggers.close();
});

test("scripted run calls tools, records usage and streams terminal events", async (t) => {
  const { engine, state, observed } = fixture(t, { type: "datetime", script: (_input, step) => step === 1
    ? answer("", [call(12)]) : answer("finished") });
  const { id } = engine.spawn(1, 10);
  const done = await state(id, "done");
  assert.equal(done.step, 2);
  assert.equal(done.tokens.output, 4);
  assert.equal(observed[1].at(-1).role, "tool");
  assert.throws(() => engine.get(2, id), { code: "not_found" });
  const frames = [];
  await streamRunEvents(engine, 1, id, { write: (frame) => frames.push(frame), end() {} });
  assert.match(frames.join(""), /event: run/);
  assert.match(frames.join(""), /finished/);
});

test("run waits for a brain and resumes when it becomes available", async (t) => {
  const { engine, state, online } = fixture(t);
  online(false);
  const { id } = engine.spawn(1, 10);
  await state(id, "waiting_for_brain");
  online(true);
  engine.resumeWaiting();
  await state(id, "done");
});

test("run Energy bounds repeated calls and trimming preserves whole tool turns", async (t) => {
  const { engine, state } = fixture(t, { type: "datetime", energy: { maxSteps: 1 }, script: () => answer("", [call(12)]) });
  const { id } = engine.spawn(1, 10);
  assert.match((await state(id, "failed")).error, /limit reached/);
  const context = [
    { role: "system", content: "System" }, { role: "user", content: "question" },
    { role: "assistant", content: "", tool_calls: [call(12), call(12)] },
    { role: "tool", content: "answer" },
  ];
  assert.deepEqual(trimMessages(context, 512).map(({ role }) => role), ["system", "user"]);
});

test("one heavy chat per brain queues a second run and kill aborts a tool", async (t) => {
  const start = Promise.withResolvers();
  const complete = Promise.withResolvers();
  const toolStarted = Promise.withResolvers();
  const killed = Promise.withResolvers();
  const { engine, state } = fixture(t, {
    type: "datetime",
    async script(_input, step) { if (step === 1) { start.resolve(); await complete.promise; return answer("", [call(12)]); } return answer("finished"); },
    toolOverride(_config, _args, _ctx, signal) {
      toolStarted.resolve();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => { killed.resolve(); reject(signal.reason); }, { once: true }));
    },
  });
  const first = engine.spawn(1, 10);
  await start.promise;
  const second = engine.spawn(1, 10);
  await waitFor(() => engine.get(1, second.id).queuePosition === 1);
  complete.resolve();
  await toolStarted.promise;
  assert.equal(engine.kill(1, first.id).state, "killed");
  await killed.promise;
  await state(second.id, "done");
});

test("stored approval gates file movement and resumes the model afterward", async (t) => {
  const { engine, state, folder, observed } = fixture(t, { type: "file_mover", script: (_input, step) => step === 1
    ? answer("", [call(12, { path: "note.txt" })]) : answer("complete") });
  const source = join(folder, "note.txt");
  writeFileSync(source, "safe");
  const { id } = engine.spawn(1, 10);
  const pending = await state(id, "awaiting_approval");
  assert.ok(existsSync(source));
  assert.throws(() => engine.decide(2, id, pending.approvals[0].id, "approved"), { code: "not_found" });
  engine.decide(1, id, pending.approvals[0].id, "approved");
  assert.ok(!existsSync(source));
  await state(id, "done");
  assert.match(observed[1].at(-1).content, /approved/);
});

test("weather results mark later tool calls as web-derived and emit an attribution event", async (t) => {
  const provenance = [];
  const { engine, state } = fixture(t, {
    type: "weather",
    script: (_input, step) => step === 1
      ? answer("", [call(12, { location: "Portland" }), call(12, { location: "Paris" })])
      : answer("Forecast ready"),
    async toolOverride(_config, _args, context) {
      provenance.push(context.webDerived);
      return { source: "web", forecast: [] };
    },
  });
  const { id } = engine.spawn(1, 10);
  await state(id, "done");
  assert.deepEqual(provenance, [false, true]);
  assert.equal(engine.events(1, id).filter(({ kind }) => kind === "weather_data").length, 2);
});

test("web search results mark a run as web-derived and emit a search attribution event", async (t) => {
  const provenance = [];
  const { engine, state, observed } = fixture(t, {
    type: "web_search",
    script: (_input, step) => step === 1
      ? answer("", [call(12, { query: "release notes" }), call(12, { query: "latest release" })])
      : answer("[Release notes](https://example.com/releases)"),
    async toolOverride(_config, _args, context) {
      provenance.push(context.webDerived);
      return { source: "web", provider: "Brave Search", results: [{ url: "https://example.com/releases" }] };
    },
  });
  const { id } = engine.spawn(1, 10);
  await state(id, "done");
  assert.deepEqual(provenance, [false, true]);
  assert.equal(engine.events(1, id).filter(({ kind }) => kind === "web_search_data").length, 2);
  assert.match(observed[1].at(-1).content, /https:\/\/example\.com\/releases/);
});

const writerArgs = { path: "reports/snapshot.md", content: "# Daily report\n\nCafé sales were up.\n" };

function writerFixture(t) {
  const run = fixture(t, { type: "file_writer", script: ({ messages }) => messages.at(-1).role === "tool"
    ? answer("complete") : answer("", [call(12, writerArgs)]) });
  mkdirSync(join(run.folder, "reports"));
  return { ...run, output: join(run.folder, writerArgs.path) };
}

test("file writer publishes the previewed bytes only after owner approval and resumes with the filename", async (t) => {
  const { engine, state, db, folder, observed, output } = writerFixture(t);
  const { id } = engine.spawn(1, 10);
  const { approvals: [pending] } = await state(id, "awaiting_approval");
  assert.equal(pending.proposal.content, writerArgs.content);
  assert.equal(existsSync(output), false);
  assert.throws(() => engine.decide(2, id, pending.id, "approved"), { code: "not_found" });

  db.exec(`CREATE TRIGGER fail_write_audit BEFORE INSERT ON audit_log WHEN NEW.action='file_write'
    BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
  assert.throws(() => engine.decide(1, id, pending.id, "approved"), /audit unavailable/);
  assert.equal(readFileSync(output, "utf8"), writerArgs.content);
  db.exec("DROP TRIGGER fail_write_audit");
  engine.decide(1, id, pending.id, "approved");
  await state(id, "done");
  assert.deepEqual(readdirSync(join(folder, "reports")), ["snapshot.md"]);
  assert.equal(db.prepare("SELECT count(*) AS count FROM audit_log WHERE action='file_write'").get().count, 1);
  assert.deepEqual(JSON.parse(observed[1].at(-1).content), {
    decision: "approved", created: { path: writerArgs.path, bytes: Buffer.byteLength(writerArgs.content) },
  });
});

test("rejecting a file write leaves the destination empty", async (t) => {
  const { engine, state, output } = writerFixture(t);
  const { id } = engine.spawn(1, 10);
  const { approvals: [pending] } = await state(id, "awaiting_approval");
  engine.decide(1, id, pending.id, "rejected");
  await state(id, "done");
  assert.equal(existsSync(output), false);
});

test("file writer refuses to clobber a late arrival or write into a replaced folder", async (t) => {
  const { engine, state, folder, output } = writerFixture(t);
  const { id } = engine.spawn(1, 10);
  const { approvals: [pending] } = await state(id, "awaiting_approval");
  writeFileSync(output, "existing");
  assert.throws(() => engine.decide(1, id, pending.id, "approved"), { code: "file_conflict" });
  assert.equal(readFileSync(output, "utf8"), "existing");
  renameSync(join(folder, "reports"), join(folder, "moved"));
  mkdirSync(join(folder, "reports"));
  assert.throws(() => engine.decide(1, id, pending.id, "approved"), { code: "path_denied" });
  assert.equal(existsSync(output), false);
});

test("long playbooks share the system budget and preserve the current task", () => {
  const context = 1536;
  const input = [
    { role: "system", content: "Use only available tools. " + "Other guidance. ".repeat(100) },
    { role: "user", content: "Report the total." },
  ];
  const playbooks = [
    { name: "First", instructions: "Check the dates. " + "😀".repeat(600) },
    { name: "Second", instructions: "Calculate the total. " + "\"".repeat(600) },
  ];
  const [system, task] = trimMessages(input, context, [], [], playbooks);
  assert.match(system.content, /^Use only available tools\./);
  assert.match(system.content, /First\nCheck the dates\./);
  assert.match(system.content, /Second\nCalculate the total\./);
  assert.ok(Buffer.byteLength(JSON.stringify(system)) <= Math.floor((context - 48 - 2) / 3));
  assert.deepEqual(task, input[1]);
});
