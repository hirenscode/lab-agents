import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/db/database.mjs";
import { revokeFileUpdateGrant } from "../src/safety/file-update-grants.mjs";
import { createPathGuard, FILE_WRITE_PREFIX } from "../src/safety/path-guard.mjs";
import { createPersonalityFiles } from "../src/personality/files.mjs";
import { createToolRegistry } from "../src/tools/registry.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { trimMessages } from "../src/runs/energy.mjs";
import { streamRunEvents } from "../src/runs/sse.mjs";
import { createTriggerService } from "../src/triggers/service.mjs";
import { fakeClock } from "../test-support/fake-clock.mjs";
import { waitFor } from "../test-support/wait.mjs";

const answer = (content, tool_calls) => ({ message: { content, tool_calls }, usage: { prompt: 4, output: 2 } });
const call = (id, args = {}) => ({ function: { name: `tool_${id}`, arguments: args } });

function fixture(t, { type, scope, script, energy, toolOverride, now, memory = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "lab-runs-"));
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO users(id,dsm_username,role,created_at) VALUES(1,'one','user','now'),(2,'two','user','now')");
  db.prepare("INSERT INTO agents(id,owner_id,name,config_json,created_at) VALUES(10,1,'Agent',?,'now')")
    .run(JSON.stringify({ task: "Do the work", energy }));
  if (type) {
    const fileChange = type === "file_mover" || type === "file_writer";
    db.prepare("INSERT INTO tool_instances(id,owner_id,type,name,scope_json,permission,created_at) VALUES(12,1,?,'Tool',?,?,'now')")
      .run(type, JSON.stringify(scope ?? (fileChange ? { mountId: "files" } : {})),
        fileChange || ["sqlite_ledger", "sqlite_trade_writer"].includes(type) ? "propose" : "read");
    db.exec("INSERT INTO agent_tools(agent_id,tool_instance_id,owner_id) VALUES(10,12,1)");
  }
  const pathGuard = createPathGuard([{ id: "files", directory: folder, mode: "write" }]);
  const personality = memory ? createPersonalityFiles(folder) : undefined;
  const tools = createToolRegistry({ database: db, pathGuard, dataDir: folder, personality });
  if (toolOverride) tools.run = toolOverride;
  let online = true;
  const observed = [];
  db.exec("INSERT INTO brains(id,name,url,priority) VALUES(1,'Fake','http://127.0.0.1:11434',1)");
  const brain = { id: 1 };
  const brains = { async select() {
    return online ? { brain, model: "fake", client: { async capabilities() { return memory ? ["tools"] : []; }, async chat(input) {
      observed.push(input.messages);
      return script ? script(input, observed.length) : answer("finished");
    } } } : null;
  } };
  const engine = createRunEngine(db, { brains, tools, pathGuard, now, personality });
  t.after(async () => { await engine.close(); db.close(); rmSync(folder, { recursive: true, force: true }); });
  return { engine, db, folder, pathGuard, tools, personality, observed, online: (value) => { online = value; },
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

const transaction = { occurredOn: "2026-11-29", amountMinor: -2450, currency: "usd",
  description: "O'Reilly groceries", category: " groceries ", reference: "Receipt 42" };
const ledgerReader = (ledger = "household") => ({ type: "sqlite_ledger_reader", permission: "read",
  name: "Read ledger", scope: { ledger } });

test("SQLite transactions wait for approval and retries record each entry only once", async (t) => {
  const { engine, db, state, tools, observed } = fixture(t, {
    type: "sqlite_ledger", scope: { ledger: "Household" },
    script: ({ messages }) => messages.at(-1).role === "tool"
      ? answer("Finished") : answer("", [call(12, transaction)]),
  });
  const request = engine.sendChat(1, 10, "Record the groceries");
  const { approvals: [pending] } = await state(request.id, "awaiting_approval");
  assert.equal(engine.approvalInbox(1).pending[0].id, pending.id);
  assert.deepEqual(pending.proposal, { kind: "ledger_transaction", ledger: "household", toolInstanceId: 12,
    transaction: { ...transaction, currency: "USD", category: "groceries" } });
  const read = (userId = 1, filters = {}, ledger) => tools.run(ledgerReader(ledger), filters, { userId });
  assert.deepEqual((await read()).transactions, []);
  assert.throws(() => engine.decide(2, request.id, pending.id, "approved"), { code: "not_found" });
  assert.throws(() => engine.decide(1, request.id, pending.id, "approved", true), { code: "invalid_approval" });

  db.exec(`CREATE TRIGGER fail_ledger_audit BEFORE INSERT ON audit_log WHEN NEW.action='ledger_transaction'
    BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END`);
  assert.throws(() => engine.decide(1, request.id, pending.id, "approved"), /simulated audit failure/);
  assert.deepEqual((await read()).transactions, []);
  db.exec("DROP TRIGGER fail_ledger_audit");

  db.exec(`CREATE TRIGGER fail_ledger_resume BEFORE UPDATE OF resume_json ON runs
    WHEN json_extract(OLD.resume_json,'$.approvalId') IS NOT NULL AND json_extract(NEW.resume_json,'$.approvalId') IS NULL
    BEGIN SELECT RAISE(ABORT, 'simulated checkpoint failure'); END`);
  assert.throws(() => engine.decide(1, request.id, pending.id, "approved"), /simulated checkpoint failure/);
  const [recorded] = (await read()).transactions;
  assert.deepEqual({ ...recorded }, { id: recorded.id, ...transaction, currency: "USD", category: "groceries" });
  db.exec("DROP TRIGGER fail_ledger_resume");
  engine.decide(1, request.id, pending.id, "approved");
  await state(request.id, "done");
  assert.deepEqual(JSON.parse(observed.at(-1).at(-1).content), { decision: "approved", recorded: { id: recorded.id, ledger: "household" } });
  assert.equal(db.prepare("SELECT count(*) AS total FROM audit_log WHERE action='ledger_transaction'").get().total, 1);
  assert.deepEqual((await read()).transactions, [recorded]);
  assert.deepEqual((await read(2)).transactions, []);
  assert.deepEqual((await read(1, {}, "another-ledger")).transactions, []);
  assert.deepEqual((await read(1, { through: "2026-11-28" })).transactions, []);
  assert.deepEqual((await read(1, { from: "2026-11-29", through: "2026-11-29" })).transactions, [recorded]);

  const second = engine.sendChat(1, 10, "Record another purchase");
  const { approvals: [another] } = await state(second.id, "awaiting_approval");
  engine.decide(1, second.id, another.id, "approved");
  await state(second.id, "done");
  const page = await read(1, { limit: 1 });
  assert.equal(page.transactions.length, 1);
  assert.equal(page.nextBeforeId, page.transactions[0].id);
  assert.deepEqual((await read(1, { beforeId: page.nextBeforeId })).transactions, [recorded]);

  const rejected = engine.sendChat(1, 10, "Propose a third transaction");
  const { approvals: [denied] } = await state(rejected.id, "awaiting_approval");
  engine.decide(1, rejected.id, denied.id, "rejected");
  await state(rejected.id, "done");
  assert.equal(db.prepare("SELECT count(*) AS total FROM ledger_transactions").get().total, 2);
});

test("SQLite ledger validates transaction fields, filters, and scope", async (t) => {
  const { tools } = fixture(t);
  const writer = { type: "sqlite_ledger", permission: "propose", name: "Write", scope: { ledger: "household" } };
  assert.throws(() => tools.instance({ ...writer, scope: { ledger: "../household" } }), { code: "invalid_tool" });
  for (const args of [
    { ...transaction, occurredOn: "2026-02-30" }, { ...transaction, amountMinor: 24.5 },
    { ...transaction, amountMinor: 0 }, { ...transaction, currency: "U-D" }, { ...transaction, description: " " },
    { ...transaction, sql: "DROP TABLE ledger_transactions" },
  ]) {
    await assert.rejects(tools.run(writer, args), { code: "invalid_tool" });
  }
  await assert.rejects(tools.run(ledgerReader(), { from: "2026-11-29", through: "2026-11-28" }, { userId: 1 }),
    { code: "invalid_tool" });
});

const btcTrade = {
  tradedAt: "2018-07-30 17:38:12", tradeId: "47652696", platform: "Coinbase Pro", assetClass: "crypto",
  instrument: "btc", currency: "usd", side: "BUY", quantity: "0.25000000", unitPrice: "8000", fee: "0", totalAmount: "2000",
};
const stockTrade = {
  ...btcTrade, tradedAt: "2025-03-07 09:01:02", platform: "Fixture Broker", assetClass: "stock",
  instrument: "NVDA", currency: "EUR", side: "SELL", quantity: "12", unitPrice: "103.45678901",
  fee: "0.05", feeCurrency: "USD", totalAmount: "1241.48146812",
};
const commodityTrade = {
  tradedAt: "2020-02-29 00:00:00", platform: "Fixture Broker", assetClass: "commodity",
  instrument: "XAU", currency: "GBP", side: "BUY", quantity: "0.00000001", unitPrice: "90071992.54740993",
  fee: "0.00000001", totalAmount: "0.90071993",
};
const tradeReader = (ledger = "securities") => ({ type: "sqlite_trade_reader", name: "Read trades",
  permission: "read", scope: { ledger } });

test("investment trade approvals preserve exact fields, read across asset classes, and prevent duplicate inserts", async (t) => {
  const { engine, db, state, tools, observed } = fixture(t, {
    type: "sqlite_trade_writer", scope: { ledger: "Securities" },
    script({ messages }) {
      if (messages.at(-1).role === "tool") return answer("Finished.");
      const trade = [btcTrade, stockTrade, commodityTrade][Number(messages[1].content)];
      return answer("", [call(12, trade)]);
    },
  });
  const read = (args = {}, userId = 1, ledger) => tools.run(tradeReader(ledger), args, { userId });
  const first = engine.spawn(1, 10, "0");
  const { approvals: [btc] } = await state(first.id, "awaiting_approval");
  assert.deepEqual(btc.proposal, { kind: "investment_trade", ledger: "securities", toolInstanceId: 12,
    trade: { ...btcTrade, instrument: "BTC", currency: "USD", quantity: "0.25", feeCurrency: "USD" } });
  assert.deepEqual((await read()).trades, []);
  assert.throws(() => engine.decide(2, first.id, btc.id, "approved"), { code: "not_found" });

  db.exec(`CREATE TRIGGER fail_trade_resume BEFORE UPDATE OF resume_json ON runs
    WHEN json_extract(OLD.resume_json,'$.approvalId') IS NOT NULL AND json_extract(NEW.resume_json,'$.approvalId') IS NULL
    BEGIN SELECT RAISE(ABORT, 'simulated checkpoint failure'); END`);
  assert.throws(() => engine.decide(1, first.id, btc.id, "approved"), /simulated checkpoint failure/);
  db.exec("DROP TRIGGER fail_trade_resume");
  engine.decide(1, first.id, btc.id, "approved");
  await state(first.id, "done");
  assert.equal(db.prepare("SELECT count(*) AS count FROM investment_trades WHERE approval_id=?").get(btc.id).count, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM audit_log WHERE action='investment_trade'").get().count, 1);

  for (const [index, decision] of [[1, "rejected"], [1, "approved"], [2, "approved"]]) {
    const run = engine.spawn(1, 10, String(index));
    const { approvals: [proposal] } = await state(run.id, "awaiting_approval");
    engine.decide(1, run.id, proposal.id, decision);
    await state(run.id, "done");
  }

  const trades = (await read()).trades;
  assert.deepEqual(trades.map(({ instrument }) => instrument), ["NVDA", "XAU", "BTC"]);
  assert.deepEqual(trades.map(({ quantity, unitPrice, fee, feeCurrency, totalAmount, currency }) =>
    [quantity, unitPrice, fee, feeCurrency, totalAmount, currency]), [
    ["12", "103.45678901", "0.05", "USD", "1241.48146812", "EUR"],
    ["0.00000001", "90071992.54740993", "0.00000001", "GBP", "0.90071993", "GBP"],
    ["0.25", "8000", "0", "USD", "2000", "USD"],
  ]);
  assert.deepEqual((await read({ from: "2020-02-29", through: "2020-02-29" })).trades, [trades[1]]);
  assert.deepEqual((await read({ assetClass: "stock", instrument: "nvda", currency: "eur" })).trades, [trades[0]]);
  assert.deepEqual((await read({ tradeId: "47652696", instrument: "BTC" })).trades, [trades[2]]);
  assert.deepEqual((await read({}, 2)).trades, []);
  assert.deepEqual((await read({}, 1, "another-ledger")).trades, []);
  await assert.rejects(read({ beforeId: trades[0].id }, 2), { code: "invalid_tool" });
  const page = await read({ limit: 1 });
  assert.equal(page.nextBeforeId, trades[0].id);
  assert.deepEqual((await read({ beforeId: page.nextBeforeId })).trades, trades.slice(1));
  const scaled = db.prepare("SELECT unit_price_scaled AS value FROM investment_trades WHERE instrument='XAU'");
  scaled.setReadBigInts(true);
  assert.equal(scaled.get().value, 9007199254740993n);

  const duplicate = engine.spawn(1, 10, "0");
  await state(duplicate.id, "done");
  assert.deepEqual(engine.get(1, duplicate.id).approvals, []);
  assert.deepEqual(JSON.parse(observed.at(-1).at(-1).content),
    { duplicate: true, tradeId: btcTrade.tradeId, existingId: trades[2].id, ledger: "securities" });
});

test("the trade writer rejects malformed dates, fields and amounts without guessing", async (t) => {
  const { tools } = fixture(t);
  const writer = { type: "sqlite_trade_writer", permission: "propose", name: "Write", scope: { ledger: "securities" } };
  for (const change of [
    { tradedAt: "2019-02-29 17:38:12" }, { tradedAt: "2018-07-30 24:00:00" },
    { quantity: "0" }, { quantity: "0.000000001" }, { quantity: 0.25 },
    { unitPrice: "0" }, { unitPrice: "92233720368.54775808" }, { totalAmount: "2e3" },
    { fee: "-0.01" }, { fee: undefined }, { currency: "U-D" }, { side: "CONVERT" },
    { tradeId: " " }, { platform: "Broker\nOther" }, { instrument: "BTC quote" },
  ]) {
    await assert.rejects(tools.run(writer, { ...btcTrade, ...change }, { userId: 1 }), { code: "invalid_tool" });
  }
  await assert.rejects(tools.run(tradeReader(), { from: "2026-01-01", through: "2025-12-31" }, { userId: 1 }),
    { code: "invalid_tool" });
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
  assert.equal(readdirSync(join(folder, "reports")).filter((name) => name.startsWith(FILE_WRITE_PREFIX)).length, 1);
  assert.equal(db.prepare("SELECT agent_id FROM agent_written_files").get().agent_id, 10);
  assert.equal(db.prepare("SELECT count(*) AS count FROM audit_log WHERE action='file_write'").get().count, 1);
  assert.deepEqual(JSON.parse(observed[1].at(-1).content), {
    decision: "approved", created: { path: writerArgs.path, bytes: Buffer.byteLength(writerArgs.content) },
  });
});

test("standing approval updates only the authorized file and can be revoked", async (t) => {
  const { engine, db, state, folder, observed } = fixture(t, { type: "file_writer", script({ messages }) {
    const last = messages.at(-1);
    if (last.role === "tool") return answer("Finished");
    const [path, content] = last.content.split("|");
    return answer("", [call(12, { path, content })]);
  } });
  mkdirSync(join(folder, "reports"));
  const output = join(folder, writerArgs.path);
  const create = engine.sendChat(1, 10, writerArgs.path + "|Original text");
  const { approvals: [first] } = await state(create.id, "awaiting_approval");
  const [pending] = engine.approvalInbox(1).pending;
  assert.equal(pending.id, first.id);
  assert.equal(pending.chatRunId, create.id);
  assert.equal(pending.agentName, "Agent");
  assert.deepEqual(engine.approvalInbox(2), { pending: [], standing: [] });
  assert.throws(() => engine.decide(1, create.id, first.id, "rejected", true), { code: "invalid_approval" });
  engine.decide(1, create.id, first.id, "approved", true);
  await state(create.id, "done");
  const [standing] = engine.approvalInbox(1).standing;
  assert.deepEqual({ ...standing }, { id: standing.id, agentId: 10, agentName: "Agent", mountId: "files", path: writerArgs.path });
  assert.throws(() => revokeFileUpdateGrant(db, 2, standing.id), { code: "not_found" });

  const update = engine.sendChat(1, 10, writerArgs.path + "|Revised text");
  const { approvals: [applied] } = await state(update.id, "done");
  assert.equal(applied.status, "approved");
  assert.equal(applied.automatic, 1);
  assert.equal(readFileSync(output, "utf8"), "Revised text");
  assert.deepEqual(engine.approvalInbox(1).pending, []);
  assert.ok(engine.events(1, update.id).some(({ kind }) => kind === "file_updated_automatically"));
  assert.equal(JSON.parse(observed.at(-1).at(-1).content).automatic, true);
  assert.equal(db.prepare("SELECT decided_by FROM approvals WHERE id=?").get(applied.id).decided_by, null);

  const unrelated = engine.sendChat(1, 10, "reports/other.md|Requires review");
  const { approvals: [other] } = await state(unrelated.id, "awaiting_approval");
  assert.equal(existsSync(join(folder, "reports", "other.md")), false);
  engine.decide(1, unrelated.id, other.id, "rejected");
  await state(unrelated.id, "done");

  revokeFileUpdateGrant(db, 1, standing.id);
  const next = engine.sendChat(1, 10, writerArgs.path + "|Again requires review");
  await state(next.id, "awaiting_approval");
  assert.equal(engine.approvalInbox(1).pending[0].runId, next.id);
  assert.deepEqual(engine.approvalInbox(1).standing, []);
  assert.equal(readFileSync(output, "utf8"), "Revised text");
});

test("a restarted standing update finishes the saved approval without repeating the write", async (t) => {
  const { engine, db, state, output } = writerFixture(t);
  const create = engine.spawn(1, 10);
  const { approvals: [first] } = await state(create.id, "awaiting_approval");
  engine.decide(1, create.id, first.id, "approved", true);
  await state(create.id, "done");

  db.exec(`CREATE TRIGGER fail_automatic_checkpoint BEFORE UPDATE OF status ON approvals WHEN OLD.automatic=1
    BEGIN SELECT RAISE(ABORT, 'checkpoint unavailable'); END`);
  const update = engine.spawn(1, 10);
  const { approvals: [interrupted] } = await state(update.id, "failed");
  assert.equal(interrupted.status, "pending");
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='file_update'").get());
  const publishedMarker = db.prepare("SELECT marker_id FROM agent_written_files").get().marker_id;

  db.exec("DROP TRIGGER fail_automatic_checkpoint");
  // A process exit at the same point leaves the run running for startup recovery.
  db.prepare("UPDATE runs SET state='running',ended_at=NULL,error=NULL WHERE id=?").run(update.id);
  engine.start();
  const { approvals: [recovered] } = await state(update.id, "done");
  assert.equal(recovered.status, "approved");
  assert.equal(recovered.id, interrupted.id);
  assert.equal(db.prepare("SELECT marker_id FROM agent_written_files").get().marker_id, publishedMarker);
  assert.equal(db.prepare("SELECT count(*) AS total FROM audit_log WHERE action='file_update'").get().total, 1);
  assert.equal(readFileSync(output, "utf8"), writerArgs.content);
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

test("a file creator can update the same file after approval; another agent cannot", async (t) => {
  const { engine, state, db, folder, tools, observed } = fixture(t, { type: "file_writer", script({ messages }) {
    const last = messages.at(-1);
    return last.role === "tool" ? answer("Finished.") : answer("", [call(12, { ...writerArgs, content: last.content })]);
  } });
  mkdirSync(join(folder, "reports"));
  const output = join(folder, writerArgs.path);
  const config = { type: "file_writer", name: "Tool", permission: "propose", scope: { mountId: "files" } };
  const creation = engine.spawn(1, 10, "Original text.");
  const { approvals: [first] } = await state(creation.id, "awaiting_approval");
  engine.decide(1, creation.id, first.id, "approved");
  await state(creation.id, "done");
  await assert.rejects(tools.run(config, writerArgs, { userId: 1, agentId: 20 }), { code: "file_conflict" });
  await assert.rejects(tools.run(config, writerArgs, { userId: 2, agentId: 10 }), { code: "file_conflict" });
  const update = engine.spawn(1, 10, "Revised text.");
  const { approvals: [pending] } = await state(update.id, "awaiting_approval");
  assert.equal(pending.proposal.previous.content, "Original text.");
  assert.equal(readFileSync(output, "utf8"), "Original text.");

  db.exec(`CREATE TRIGGER fail_update_audit BEFORE INSERT ON audit_log WHEN NEW.action='file_update'
    BEGIN SELECT RAISE(ABORT, 'update audit unavailable'); END`);
  assert.throws(() => engine.decide(1, update.id, pending.id, "approved"), /update audit unavailable/);
  assert.equal(readFileSync(output, "utf8"), "Revised text.");
  db.exec("DROP TRIGGER fail_update_audit");
  engine.decide(1, update.id, pending.id, "approved");
  await state(update.id, "done");
  assert.deepEqual(JSON.parse(observed.at(-1).at(-1).content), {
    decision: "approved", updated: { path: writerArgs.path, bytes: Buffer.byteLength("Revised text.") },
  });
  assert.equal(readdirSync(join(folder, "reports")).filter((name) => name.startsWith(FILE_WRITE_PREFIX)).length, 1);
  const last = engine.spawn(1, 10, "Third version.");
  const { approvals: [lastPending] } = await state(last.id, "awaiting_approval");
  engine.decide(1, last.id, lastPending.id, "approved");
  await state(last.id, "done");
  assert.equal(readFileSync(output, "utf8"), "Third version.");
});

test("a stale update cannot overwrite externally edited or replaced content", async (t) => {
  const { engine, state, tools, output } = writerFixture(t);
  const create = engine.spawn(1, 10);
  const { approvals: [createProposal] } = await state(create.id, "awaiting_approval");
  engine.decide(1, create.id, createProposal.id, "approved");
  await state(create.id, "done");
  const update = engine.spawn(1, 10);
  const { approvals: [updateProposal] } = await state(update.id, "awaiting_approval");
  writeFileSync(output, "User's in-place change.");
  assert.throws(() => engine.decide(1, update.id, updateProposal.id, "approved"), { code: "file_conflict" });
  assert.equal(readFileSync(output, "utf8"), "User's in-place change.");
  writeFileSync(output + ".external", writerArgs.content);
  renameSync(output + ".external", output);
  const config = { type: "file_writer", name: "Tool", permission: "propose", scope: { mountId: "files" } };
  await assert.rejects(tools.run(config, writerArgs, { userId: 1, agentId: 10 }), { code: "file_conflict" });
});

test("an agent without saved tools can propose and append to its own memory with approval", async (t) => {
  const remember = (args) => ({ function: { name: "remember", arguments: args } });
  const { engine, state, personality, observed } = fixture(t, { memory: true, script(input, step) {
    assert.ok(input.tools.some(({ function: fn }) => fn.name === "remember"));
    return step === 1 ? answer("", [
      remember({ content: "Target another file", file: "soul" }),
      remember({ content: "The user prefers metric units." }),
    ]) : answer("Remembered.");
  } });
  const { id } = engine.sendChat(1, 10, "Remember that I prefer metric units.");
  const { approvals: [pending] } = await state(id, "awaiting_approval");
  assert.equal(pending.proposal.name, "memory");
  assert.equal(pending.proposal.selfMemory, true);
  assert.equal(personality.get({ id: 10 }, "memory").content, "");
  assert.throws(() => engine.decide(2, id, pending.id, "approved"), { code: "not_found" });
  engine.decide(1, id, pending.id, "approved");
  await state(id, "done");
  assert.match(personality.get({ id: 10 }, "memory").content, /prefers metric units/);
  assert.equal(personality.get({ id: 10 }, "soul").content, "");
  assert.match(observed[1].find(({ role }) => role === "tool").content, /short memory entry/);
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
