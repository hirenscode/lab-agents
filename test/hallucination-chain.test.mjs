import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createOllamaClient } from "../src/brains/ollama.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { createRunEngine } from "../src/runs/engine.mjs";
import { createPathGuard } from "../src/safety/path-guard.mjs";
import { createToolRegistry } from "../src/tools/registry.mjs";
import { defaultClaim, scriptedModel, scriptedReply, startScriptedOllama } from "../test-support/scripted-ollama.mjs";
import { waitFor } from "../test-support/wait.mjs";

// The EA -> CFO -> DBA chain from runs 184-187. The DBA starts with no tools.
function chain(t, { gateTasks = true, chatImpl } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lab-chain-"));
  const pathGuard = createPathGuard([]);
  const database = openDatabase(join(dir, "data.sqlite"));
  const tools = createToolRegistry({ pathGuard, dataDir: dir, database });
  const team = (task, teamIds = [], description = "") => JSON.stringify({ task, description, teamIds });
  database.prepare("INSERT INTO users(id,dsm_username,role,created_at) VALUES(1,'one','user','now')").run();
  const agent = database.prepare("INSERT INTO agents(id,owner_id,name,config_json,created_at) VALUES(?,1,?,?,'now')");
  agent.run(30, "DBA", team("Create and manage database tables.", [], "Database Administrator"));
  agent.run(20, "CFO", team("Coordinate finance work with the DBA.", [30], "Chief Finance Officer"));
  agent.run(10, "Assistant", team("Route requests to the right teammate.", [20], "Executive Assistant"));
  database.exec(`INSERT INTO triggers(agent_id,kind,spec_json) VALUES
    (20,'agent_aware','{"mode":"both"}'),(30,'agent_aware','{"mode":"both"}')`);
  const brains = { async select() {
    return { brain: { id: 1 }, model: scriptedModel, client: {
      async chat(input) {
        const message = chatImpl ? await chatImpl(input) : scriptedReply(input);
        return { message, usage: { prompt: 2, output: 4 } };
      },
    } };
  } };
  database.prepare("INSERT INTO brains(id,name,url,priority) VALUES(1,'Scripted','http://127.0.0.1:11500',1)").run();
  const engine = createRunEngine(database, { pathGuard, tools, brains, gateTasks });
  function addTool(id, agentId, type, scope = {}, permission = "propose") {
    database.prepare("INSERT INTO tool_instances(id,owner_id,type,name,scope_json,permission,created_at) VALUES(?,1,?,?,?,?,'now')")
      .run(id, type, type, JSON.stringify(scope), permission);
    database.prepare("INSERT INTO agent_tools(agent_id,tool_instance_id,owner_id) VALUES(?,?,1)").run(agentId, id);
  }
  t.after(async () => {
    await engine.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { database, engine, addTool };
}

test("scripted Ollama speaks the streaming protocol with tool calls and text", async (t) => {
  const server = await startScriptedOllama();
  t.after(() => server.close());
  const client = createOllamaClient(`http://127.0.0.1:${server.address().port}`);
  assert.deepEqual(await client.models(), [scriptedModel]);
  assert.ok((await client.capabilities(scriptedModel)).includes("tools"));
  const teammate = { type: "function", function: { name: "tool_teammate_2", description: "Receiver: CFO. Specialty: x", parameters: {} } };
  const delegated = await client.chat({ model: scriptedModel, messages: [{ role: "user", content: "Create it" }], tools: [teammate] });
  assert.deepEqual(delegated.message.tool_calls, [{ function: { name: "tool_teammate_2", arguments: { mode: "task", message: "Create it" } } }]);
  const deltas = [];
  const claimed = await client.chat({ model: scriptedModel, messages: [{ role: "user", content: "Create it" }], onDelta: (d) => deltas.push(d) });
  assert.equal(claimed.message.content, defaultClaim);
  assert.ok(deltas.length > 1);
});

test("delegation gate denies task handoff when neither CFO nor DBA has any action tools", async (t) => {
  const { database, engine } = chain(t);
  const turn = engine.sendChat(1, 10, "Create the securities_tx table");
  await waitFor(() => engine.get(1, turn.id).state === "done");
  assert.equal(database.prepare("SELECT count(*) AS n FROM agent_messages").get().n, 0, "no child run was spawned");
  const denied = engine.events(1, turn.id).find(({ kind }) => kind === "agent_message_denied");
  assert.ok(denied);
  assert.match(denied.payload.error, /CFO has no action tools for a delegated task/);
  const [reply] = engine.chat(1, 10);
  assert.doesNotMatch(reply.reply, /I have created/);
  assert.match(reply.reply, /CFO has no action tools/);
});

test("delegation gate blocks CFO -> DBA task when CFO has an action tool and DBA has none", async (t) => {
  const seen = new Map();
  const { database, engine, addTool } = chain(t, {
    chatImpl(input) {
      const name = input.messages[0].content.match(/^You are ([^.]+)\./)?.[1];
      seen.set(name, { system: input.messages[0].content, tools: input.tools });
      return scriptedReply(input);
    },
  });
  addTool(21, 20, "personality_proposal");
  const turn = engine.sendChat(1, 10, "Create the securities_tx table");
  await waitFor(() => engine.get(1, turn.id).state === "done");

  const hops = database.prepare("SELECT parent_run_id AS parent, child_run_id AS child, mode FROM agent_messages ORDER BY id").all();
  assert.equal(hops.length, 1, "Assistant -> CFO ran, CFO -> DBA was denied");
  assert.equal(database.prepare("SELECT count(*) AS n FROM runs WHERE agent_id=30").get().n, 0, "DBA never ran");
  const denied = engine.events(1, hops[0].child).find(({ kind }) => kind === "agent_message_denied");
  assert.ok(denied);
  assert.match(denied.payload.error, /DBA has no action tools for a delegated task/);
  const dbaTool = seen.get("CFO").tools.find(({ function: fn }) => fn.name === "tool_teammate_30");
  assert.match(dbaTool.function.description, /Accepts: question\. Actions: none \(questions only\)\./);
  assert.match(seen.get("CFO").system, /Your actions: Personality Proposal\./);
  const [reply] = engine.chat(1, 10);
  assert.doesNotMatch(reply.reply, /I have created/);
  assert.match(reply.reply, /DBA has no action tools/);
});

test("toolless DBA still answers questions and advertises real actions once equipped", async (t) => {
  const seen = new Map();
  const { engine, addTool } = chain(t, {
    chatImpl(input) {
      const name = input.messages[0].content.match(/^You are ([^.]+)\./)?.[1];
      seen.set(name, { system: input.messages[0].content, tools: input.tools });
      const last = input.messages.at(-1);
      if (last.role === "tool") return { content: JSON.parse(last.content).reply };
      const teammate = input.tools.find(({ function: fn }) => /^Receiver: /.test(fn.description));
      if (teammate) {
        return { content: "", tool_calls: [{ function: { name: teammate.function.name, arguments: { mode: "question", message: "Suggest columns" } } }] };
      }
      return { content: "Use TEXT for trade_id and asset." };
    },
  });
  const first = engine.sendChat(1, 10, "Brainstorm a schema");
  await waitFor(() => engine.get(1, first.id).state === "done");
  assert.equal(engine.chat(1, 10)[0].reply, "Use TEXT for trade_id and asset.");
  assert.match(seen.get("DBA").system, /Your actions: none\. Never claim an action happened/);

  addTool(31, 30, "sqlite_table_creator");
  const second = engine.sendChat(1, 20, "Check DBA capabilities");
  await waitFor(() => engine.get(1, second.id).state === "done");
  const dbaTool = seen.get("CFO").tools.find(({ function: fn }) => fn.name === "tool_teammate_30");
  assert.match(dbaTool.function.description, /Accepts: both\. Actions: SQLite Table Creator\./);
});
