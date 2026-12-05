import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { createSkillStore } from "../src/api/skills.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { createPathGuard } from "../src/safety/path-guard.mjs";
import { createToolRegistry } from "../src/tools/registry.mjs";
import { createTriggerService } from "../src/triggers/service.mjs";
import { fakeClock } from "../test-support/fake-clock.mjs";
import { waitFor } from "../test-support/wait.mjs";

const answer = (content, tool_calls) => ({ message: { content, tool_calls }, usage: { prompt: 2, output: 4 } });
const call = (id, args) => ({ function: { name: `tool_${id}`, arguments: args } });
const lastTool = (input) => JSON.parse(input.messages.at(-1).content);

function fixture(t, initialScript, now) {
  const dir = mkdtempSync(join(tmpdir(), "lab-aware-"));
  const shared = join(dir, "share");
  mkdirSync(shared);
  const filename = join(dir, "data.sqlite");
  const pathGuard = createPathGuard([{ id: "share", directory: shared, mode: "write" }]);
  const tools = createToolRegistry({
    pathGuard, dataDir: dir,
    async fetchAllowed() { return { statusCode: 200, body: Buffer.from("Web reference") }; },
  });
  let database = openDatabase(filename);
  let script = initialScript;
  database.exec(`
    INSERT INTO users(id,dsm_username,role,created_at) VALUES(1,'one','user','now'),(2,'two','user','now');
    INSERT INTO agents(id,owner_id,name,config_json,created_at) VALUES
      (10,1,'Caller','{"task":"Contact another agent"}','now'),
      (20,1,'Receiver','{"task":"Help with local tasks"}','now'),
      (30,1,'Helper','{"task":"Help with files"}','now'),
      (40,2,'Another user','{"task":"Private task"}','now');
    INSERT INTO brains(id,name,url,priority) VALUES (1,'Fake','http://127.0.0.1:11434',1);
  `);
  const brains = { async select() {
    return { brain: { id: 1 }, model: "fake", client: { chat(input) {
      const name = input.messages[0].content.match(/^You are ([^.]+)\./)?.[1];
      return script(name, input);
    } } };
  } };
  let engine = createRunEngine(database, { pathGuard, tools, brains, now });
  function addTool(id, agent, type, scope = {}, permission = "read") {
    const owner = database.prepare("SELECT owner_id FROM agents WHERE id=?").get(agent).owner_id;
    database.prepare("INSERT INTO tool_instances(id,owner_id,type,name,scope_json,permission,created_at) VALUES(?,?,?,?,?,?,'now')")
      .run(id, owner, type, type === "agent_message" ? "Contact agent" : type, JSON.stringify(scope), permission);
    database.prepare("INSERT INTO agent_tools(agent_id,tool_instance_id,owner_id) VALUES(?,?,?)").run(agent, id, owner);
  }
  function awareness(agentId, mode = "both", enabled = true, id) {
    const owner = agentId === 40 ? 2 : 1;
    return createTriggerService(database, { engine, pathGuard })
      .save(owner, agentId, { kind: "agent_aware", enabled, spec: { mode } }, id);
  }
  t.after(async () => {
    await engine.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    shared, addTool, awareness,
    detachTool(agent, tool) {
      database.prepare("DELETE FROM agent_tools WHERE agent_id=? AND tool_instance_id=?").run(agent, tool);
    },
    get skills() { return createSkillStore(database); },
    attachSkill(agent, skill) {
      database.prepare("INSERT INTO agent_skills(agent_id,skill_id,owner_id) VALUES(?,?,1)").run(agent, skill);
    },
    profile(id, settings) {
      database.prepare("UPDATE agents SET config_json=? WHERE id=?").run(JSON.stringify(settings), id);
    },
    savedTask(id) {
      return database.prepare("SELECT json_extract(config_json, '$.task') AS task FROM agents WHERE id=?").get(id).task;
    },
    get engine() { return engine; },
    waiting(id, state) { return waitFor(() => { const row = engine.get(1, id); return row.state === state && row; }); },
    messages() { return database.prepare("SELECT * FROM agent_messages ORDER BY id").all(); },
    async restart(next) {
      await engine.close();
      database.close();
      script = next;
      database = openDatabase(filename);
      engine = createRunEngine(database, { pathGuard, tools, brains, now });
      engine.start();
    },
  };
}

test("a run exposes more than eight saved tools and a teammate to the model", async (t) => {
  const savedTools = Array.from({ length: 9 }, (_, index) => index + 11);
  const f = fixture(t, (agent, input) => {
    assert.equal(agent, "Caller");
    const names = input.tools.map(({ function: fn }) => fn.name);
    for (const id of savedTools) assert.ok(names.includes(`tool_${id}`));
    assert.ok(names.includes("tool_teammate_20"));
    if (input.messages.at(-1).role !== "tool") return answer("", [call(savedTools.at(-1), {})]);
    assert.ok(lastTool(input).utc);
    return answer("I checked the time.");
  });
  f.profile(10, { task: "Check the time", teamIds: [20] });
  f.awareness(20, "question");
  for (const id of savedTools) f.addTool(id, 10, "datetime");
  const run = f.engine.sendChat(1, 10, "What time is it?");
  await f.waiting(run.id, "done");
  assert.equal(f.engine.chat(1, 10)[0].reply, "I checked the time.");
});

test("a question runs the opted-in receiver on the same brain and returns its answer to the caller", async (t) => {
  let received = false;
  const f = fixture(t, (agent, input) => {
    if (agent === "Receiver") {
      received = true;
      assert.equal(input.messages.at(-1).content, "What time is it?");
      assert.deepEqual(input.tools.map(({ function: fn }) => fn.name), ["tool_21"]);
      assert.match(input.messages[0].content, /Another agent sent a question/);
      return answer("A useful answer");
    }
    if (input.messages.at(-1).role === "tool") {
      const receivedReply = lastTool(input);
      assert.equal(receivedReply.reply, "A useful answer");
      assert.equal(receivedReply.outcome, "answered");
      assert.equal(receivedReply.verified, true);
      assert.deepEqual(receivedReply.effects, []);
      assert.equal(receivedReply.note, undefined);
      return answer("Received the answer");
    }
    assert.match(input.tools[0].function.description, /Receiver: Receiver/);
    return answer("", [call(11, { message: "What time is it?" })]);
  });
  f.awareness(20, "question");
  f.addTool(11, 10, "agent_message", { agentId: 20 });
  f.addTool(21, 20, "datetime");
  f.addTool(22, 20, "file_mover", { mountId: "share" }, "propose");
  const parent = f.engine.spawn(1, 10);
  await f.waiting(parent.id, "done");
  assert.ok(received);
  const [message] = f.messages();
  const exchange = {
    id: message.id, mode: "question", senderRunId: parent.id, senderName: "Caller",
    receiverRunId: message.child_run_id, receiverName: "Receiver",
    message: "What time is it?", reply: "A useful answer", state: "done",
  };
  assert.deepEqual(f.engine.details(1, parent.id).conversation, [exchange]);
  assert.deepEqual(f.engine.details(1, message.child_run_id).conversation, [exchange]);
  assert.throws(() => f.engine.details(2, parent.id), { code: "not_found" });
  assert.throws(() => f.engine.details(2, message.child_run_id), { code: "not_found" });
  assert.ok(f.engine.events(1, parent.id).some(({ kind }) => kind === "agent_reply"));
  assert.ok(f.engine.events(1, message.child_run_id).some(({ kind }) => kind === "agent_received"));
  assert.equal(message.mode, "question");
});

test("a delegated task waits for the receiving agent's normal approval before replying", async (t) => {
  const f = fixture(t, (agent, input) => {
    if (input.messages.at(-1).role === "tool") {
      if (agent === "Caller") {
        const result = lastTool(input);
        assert.equal(result.reply, "Moved with approval");
        assert.equal(result.outcome, "completed");
        assert.equal(result.verified, true);
        assert.equal(result.effects.length, 1);
        assert.equal(result.effects[0].kind, "file_quarantine");
        assert.equal(result.effects[0].status, "applied");
      }
      return answer(agent === "Caller" ? "Task reply received" : "Moved with approval");
    }
    return agent === "Caller"
      ? answer("", [call(11, { mode: "task", message: "Move the test file" })])
      : answer("", [call(21, { path: "sample.txt" })]);
  });
  f.awareness(20, "task");
  f.addTool(11, 10, "agent_message", { agentId: 20 });
  f.addTool(21, 20, "file_mover", { mountId: "share" }, "propose");
  const source = join(f.shared, "sample.txt");
  writeFileSync(source, "fixture");
  const parent = f.engine.sendChat(1, 10, "Move the test file");
  await f.waiting(parent.id, "waiting_for_agent");
  const [message] = f.messages();
  const child = await f.waiting(message.child_run_id, "awaiting_approval");
  assert.ok(existsSync(source));
  const waiting = f.engine.details(1, parent.id);
  assert.equal(waiting.state, "waiting_for_agent");
  assert.equal(waiting.conversation[0].message, "Move the test file");
  assert.equal(waiting.conversation[0].state, "awaiting_approval");
  assert.equal(waiting.conversation[0].reply, "");
  const [pending] = f.engine.approvalInbox(1).pending;
  assert.equal(pending.runId, child.id);
  assert.equal(pending.chatRunId, parent.id);
  assert.equal(pending.agentName, "Receiver");
  f.engine.decide(1, child.id, child.approvals[0].id, "approved");
  await f.waiting(parent.id, "done");
  assert.equal(existsSync(source), false);
  const [chatTurn] = f.engine.chat(1, 10);
  assert.equal(chatTurn.outcome, "completed");
  assert.equal(chatTurn.effects.length, 1);
  assert.equal(chatTurn.delegations[0].outcome, "completed");
});

test("waiting callers resume after restart without creating another delivery", async (t) => {
  const called = (agent, input) => {
    if (agent === "Caller") {
      return input.messages.at(-1).role === "tool"
        ? answer(lastTool(input).reply) : answer("", [call(11, { message: "Please reply" })]);
    }
  };
  const f = fixture(t, (agent, input) => agent === "Caller" ? called(agent, input)
    : setTimeout(60_000, undefined, { signal: input.signal }));
  f.awareness(20);
  f.addTool(11, 10, "agent_message", { agentId: 20 });
  const parent = f.engine.spawn(1, 10);
  await f.waiting(parent.id, "waiting_for_agent");
  const [before] = f.messages();
  await f.waiting(before.child_run_id, "running");
  await f.restart((agent, input) => agent === "Caller" ? called(agent, input) : answer("Recovered reply"));
  await f.waiting(parent.id, "done");
  assert.deepEqual(f.messages(), [before]);
  assert.equal(f.engine.details(1, parent.id).conversation[0].reply, "Recovered reply");
  assert.ok(f.engine.events(1, parent.id).some(({ kind, payload }) => kind === "done" && payload.result === "Recovered reply"));
});

test("killing a caller also cancels its active delegated run", async (t) => {
  const f = fixture(t, (agent, input) => agent === "Caller" ? answer("", [call(11, { message: "Wait here" })])
    : setTimeout(60_000, undefined, { signal: input.signal }));
  f.awareness(20);
  f.addTool(11, 10, "agent_message", { agentId: 20 });
  const parent = f.engine.spawn(1, 10);
  await f.waiting(parent.id, "waiting_for_agent");
  const [child] = f.messages();
  await f.waiting(child.child_run_id, "running");
  assert.equal(f.engine.kill(1, parent.id).state, "killed");
  assert.equal(f.engine.get(1, child.child_run_id).state, "killed");
  const [exchange] = f.engine.details(1, parent.id).conversation;
  assert.equal(exchange.state, "killed");
  assert.equal(exchange.reply, "");
});

test("delivery refuses agents outside the owner, unavailable recipients, and cycles", async (t) => {
  const replies = [];
  const f = fixture(t, (agent, input) => {
    if (input.messages.at(-1).role === "tool") {
      const result = lastTool(input);
      if (agent === "Receiver") {
        assert.match(result.error, /cannot revisit/);
        return answer("Cycle prevented");
      }
      replies.push(...input.messages.filter(({ role }) => role === "tool").map(({ content }) => JSON.parse(content)));
      return answer("Done");
    }
    return agent === "Receiver" ? answer("", [call(21, { message: "Try the caller again" })]) : answer("", [
      call(11, { message: "Another user's agent" }), call(12, { message: "Agent Aware is off" }), call(13, { message: "Reach the receiver" }),
    ]);
  });
  f.awareness(10);
  f.awareness(20);
  f.awareness(30, "both", false);
  f.awareness(40);
  f.addTool(11, 10, "agent_message", { agentId: 40 });
  f.addTool(12, 10, "agent_message", { agentId: 30 });
  f.addTool(13, 10, "agent_message", { agentId: 20 });
  f.addTool(21, 20, "agent_message", { agentId: 10 });
  await f.waiting(f.engine.spawn(1, 10).id, "done");
  assert.equal(f.messages().length, 1);
  assert.equal(replies.length, 3);
  assert.match(replies[0].error, /unavailable/);
  assert.match(replies[1].error, /turned off/);
  assert.equal(replies[2].reply, "Cycle prevented");
});

test("a web result is marked web-derived and blocks a later file-changing delegation", async (t) => {
  let outputs;
  const f = fixture(t, (agent, input) => {
    if (agent === "Receiver") {
      return input.messages.at(-1).role === "tool" ? answer("Web-derived reply")
        : answer("", [call(21, { url: "https://example.com/" })]);
    }
    assert.equal(agent, "Caller");
    if (input.messages.at(-1).role === "tool") {
      outputs = input.messages.filter(({ role }) => role === "tool").map(({ content }) => JSON.parse(content));
      return answer("Done");
    }
    return answer("", [call(11, { message: "Find a web reference" }),
      call(12, { mode: "task", message: "Move a file" })]);
  });
  f.awareness(20);
  f.awareness(30);
  f.addTool(11, 10, "agent_message", { agentId: 20 });
  f.addTool(12, 10, "agent_message", { agentId: 30 });
  f.addTool(21, 20, "web_fetch", { allowedDomains: ["example.com"] });
  f.addTool(31, 30, "file_mover", { mountId: "share" }, "propose");
  const parent = f.engine.spawn(1, 10);
  await f.waiting(parent.id, "done");
  assert.equal(f.messages().length, 1);
  assert.equal(outputs[0].source, "web");
  assert.match(outputs[1].error, /web access with file-changing tools/);
  const blocked = f.engine.events(1, parent.id).find(({ kind }) => kind === "agent_message_denied");
  assert.deepEqual(blocked.payload, { tool: "Contact agent", error: outputs[1].error });
});

test("a human chats with the same assistant, which delegates by specialty and remembers completed turns", async (t) => {
  const f = fixture(t, (agent, input) => {
    const last = input.messages.at(-1);
    if (agent === "Receiver") {
      if (last.role !== "tool") return answer("", [call(21, { symbol: "NVDA", date: "2026-11-25" })]);
      const position = lastTool(input);
      assert.equal(position.status, "ok");
      return answer(`NVDA closed at $${position.closeUsd}. ${position.shares} shares, unrealized P/L $${position.unrealizedProfitLossUsd}.`);
    }
    if (agent === "Helper") return answer("The housing update is available for the configured area.");
    if (last.role === "tool") return answer(lastTool(input).reply);
    const market = input.tools.find(({ function: fn }) => fn.description.includes("Daily stock closes"));
    const housing = input.tools.find(({ function: fn }) => fn.description.includes("Housing inventory"));
    assert.ok(market && housing);
    if (last.content === "What about housing?") {
      assert.ok(input.messages.some(({ role, content }) => role === "assistant" && content.includes("unrealized P/L")));
      return answer("", [call("teammate_30", { message: "What about housing?" })]);
    }
    assert.equal(last.content, "What was the NVDA close and our profit or loss?");
    return answer("", [call("teammate_20", { message: last.content })]);
  });
  f.profile(10, { task: "Coordinate the team", teamIds: [20, 30] });
  f.profile(20, { task: "Update the spreadsheet daily", description: "Daily stock closes and portfolio cost basis." });
  f.profile(30, { task: "Track local housing", description: "Housing inventory, sales prices and days on market." });
  f.awareness(20, "question");
  f.awareness(30, "question");
  f.addTool(21, 20, "portfolio_close", { mountId: "share" });
  writeFileSync(join(f.shared, "closes.csv"), "symbol,date,close_usd\nNVDA,2026-11-25,120.50\n");
  writeFileSync(join(f.shared, "holdings.csv"), "symbol,as_of,shares,cost_basis_usd\nNVDA,2026-11-25,10,1000\n");
  const first = f.engine.sendChat(1, 10, "What was the NVDA close and our profit or loss?");
  assert.throws(() => f.engine.sendChat(1, 10, "Double submit"), { code: "chat_busy" });
  assert.throws(() => f.engine.chat(2, 10), { code: "not_found" });
  await f.waiting(first.id, "done");
  const [turn] = f.engine.chat(1, 10);
  assert.equal(turn.reply, "NVDA closed at $120.50. 10 shares, unrealized P/L $205.00.");
  assert.deepEqual(turn.delegations.map(({ name, state }) => ({ name, state })), [{ name: "Receiver", state: "done" }]);
  const second = f.engine.sendChat(1, 10, "What about housing?");
  await f.waiting(second.id, "done");
  assert.deepEqual(f.engine.chat(1, 10).map(({ delegations }) => delegations.map(({ name }) => name)), [["Receiver"], ["Helper"]]);
  assert.equal(f.savedTask(10), "Coordinate the team");
});

test("a new assistant chat can delegate file changes after earlier web replies", async (t) => {
  let callerContext;
  const f = fixture(t, (agent, input) => {
    const last = input.messages.at(-1);
    if (last.role === "tool") {
      const result = lastTool(input);
      assert.equal(result.error, undefined);
      if (agent === "Receiver" && last.tool_name === "tool_21") return answer("Web-derived reply");
      return answer(result.reply ?? "Moved with approval");
    }
    if (agent === "Helper") return answer("", [call(31, { path: "sample.txt" })]);
    if (agent === "Receiver") {
      if (last.content === "Look up a reference") return answer("", [call(21, { url: "https://example.com/" })]);
      return answer("", [call(22, { mode: "task", message: last.content })]);
    }
    callerContext = input.messages.slice(1, -1).map(({ content }) => content);
    if (last.content === "Keep the file name handy") return answer("The file is sample.txt");
    const mode = last.content === "Look up a reference" ? "question" : "task";
    return answer("", [call("teammate_20", { mode, message: last.content })]);
  });
  f.profile(10, { task: "Coordinate the team", teamIds: [20] });
  const receiverTrigger = f.awareness(20, "question");
  f.awareness(30, "task");
  f.addTool(21, 20, "web_fetch", { allowedDomains: ["example.com"] });
  f.addTool(22, 20, "agent_message", { agentId: 30 });
  f.addTool(31, 30, "file_mover", { mountId: "share" }, "propose");
  const first = f.engine.sendChat(1, 10, "Look up a reference");
  await f.waiting(first.id, "done");
  assert.equal(f.engine.chat(1, 10)[0].reply, "Web-derived reply");

  const local = f.engine.sendChat(1, 10, "Keep the file name handy");
  await f.waiting(local.id, "done");
  assert.deepEqual(callerContext, ["Look up a reference", "Web-derived reply"]);

  f.detachTool(20, 21);
  f.awareness(20, "both", true, receiverTrigger.id);
  const file = join(f.shared, "sample.txt");
  writeFileSync(file, "fixture");
  const parent = f.engine.sendChat(1, 10, "Move the sample file");
  await f.waiting(parent.id, "waiting_for_agent");
  assert.deepEqual(callerContext, []);

  const approval = await waitFor(() => {
    const delivery = f.messages().find(({ parent_run_id }) => parent.id === parent_run_id);
    const helper = f.messages().find(({ parent_run_id }) => delivery?.child_run_id === parent_run_id);
    return helper && f.engine.get(1, helper.child_run_id).approvals[0];
  });
  const [, receiver, helper] = f.messages();
  assert.equal(receiver.input_web, 0);
  assert.equal(helper.input_web, 0);
  assert.ok(existsSync(file));
  f.engine.decide(1, helper.child_run_id, approval.id, "approved");
  await f.waiting(parent.id, "done");
  assert.equal(f.engine.chat(1, 10).at(-1).reply, "Moved with approval");
  assert.equal(existsSync(file), false);
});

test("chat preserves the distinct send and reply timestamps across restart", async (t) => {
  const clock = fakeClock("2026-11-26T07:59:58.000Z");
  const f = fixture(t, () => {
    clock.advance(5_000);
    return answer("Here is your reply");
  }, clock.now);
  const sent = f.engine.sendChat(1, 10, "Hello");
  assert.equal(sent.sentAt, "2026-11-26T07:59:58.000Z");
  assert.equal(sent.repliedAt, null);
  await f.waiting(sent.id, "done");
  await f.restart(() => assert.fail("The completed turn should not run again"));
  const [completed] = f.engine.chat(1, 10);
  assert.equal(completed.sentAt, sent.sentAt);
  assert.equal(completed.repliedAt, "2026-11-26T08:00:03.000Z");
  assert.equal(completed.reply, "Here is your reply");
});

test("a run pins owner skills across restart, and delegated questions retain only read tools", async (t) => {
  const prompts = new Map();
  const script = (agent, input) => {
    const system = input.messages[0].content;
    const last = input.messages.at(-1);
    if (agent === "Caller" && last.content === "Contact the receiver") {
      return answer("", [call(11, { message: "Check the local instructions" })]);
    }
    prompts.set(agent, system);
    if (agent === "Receiver") assert.deepEqual(input.tools.map(({ function: { name } }) => name), ["tool_21"]);
    return answer("Done");
  };
  const f = fixture(t, script);
  f.awareness(20, "question");
  f.addTool(11, 10, "agent_message", { agentId: 20 });
  f.addTool(21, 20, "datetime");
  f.addTool(22, 20, "file_mover", { mountId: "share" }, "propose");

  const draft = { name: "Team reporting", instructions: "Follow the original procedure." };
  const skill = f.skills.save(1, draft);
  f.attachSkill(10, skill.id);
  f.attachSkill(20, skill.id);
  const queued = f.engine.spawn(1, 10, "Check the original procedure", { defer: true });
  const updated = f.skills.save(1, { ...draft, revision: skill.revision, instructions: "Follow the revised procedure." }, skill.id);
  await f.restart(script);
  await f.waiting(queued.id, "done");
  assert.match(prompts.get("Caller"), /original procedure/);
  assert.deepEqual(f.engine.details(1, queued.id).skills,
    [{ id: skill.id, name: skill.name, revision: skill.revision }]);

  const chat = f.engine.sendChat(1, 10, "Contact the receiver");
  await f.waiting(chat.id, "done");
  assert.match(prompts.get("Caller"), /revised procedure/);
  assert.match(prompts.get("Receiver"), /revised procedure/);
  const delegatedId = f.engine.chat(1, 10)[0].delegations[0].id;
  assert.deepEqual(f.engine.details(1, delegatedId).skills,
    [{ id: skill.id, name: skill.name, revision: updated.revision }]);

  const unrelated = f.engine.spawn(1, 30, "A run with its own tools");
  await f.waiting(unrelated.id, "done");
  assert.doesNotMatch(prompts.get("Helper"), /Team reporting/);
  f.skills.setArchived(1, skill.id, true);
  const archived = f.engine.spawn(1, 10, "Use current guidance");
  await f.waiting(archived.id, "done");
  assert.deepEqual(f.engine.details(1, archived.id).skills, []);
  assert.doesNotMatch(prompts.get("Caller"), /Team reporting/);
});
