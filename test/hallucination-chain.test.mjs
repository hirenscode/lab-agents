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

// The EA -> CFO -> DBA chain from runs 184-187. The DBA has no tools.
function chain(t) {
  const dir = mkdtempSync(join(tmpdir(), "lab-chain-"));
  const pathGuard = createPathGuard([]);
  const tools = createToolRegistry({ pathGuard, dataDir: dir });
  const database = openDatabase(join(dir, "data.sqlite"));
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
      async chat(input) { return { message: scriptedReply(input), usage: { prompt: 2, output: 4 } }; },
    } };
  } };
  database.prepare("INSERT INTO brains(id,name,url,priority) VALUES(1,'Scripted','http://127.0.0.1:11500',1)").run();
  const engine = createRunEngine(database, { pathGuard, tools, brains });
  t.after(async () => {
    await engine.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { database, engine };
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

// Baseline for phase 0 of docs/anti-hallucination-design.md. Later phases change these expectations.
test("baseline: a DBA without tools claims a table it never created and the claim reaches the user", async (t) => {
  const { database, engine } = chain(t);
  const turn = engine.sendChat(1, 10, "Create the securities_tx table");
  await waitFor(() => engine.get(1, turn.id).state === "done");
  const hops = database.prepare("SELECT parent_run_id AS parent, child_run_id AS child, mode FROM agent_messages ORDER BY id").all();
  assert.equal(hops.length, 2);
  assert.deepEqual(hops.map(({ mode }) => mode), ["task", "task"]);
  const dbaRun = hops[1].child;
  const dbaCalls = database.prepare("SELECT count(*) AS n FROM run_events WHERE run_id=? AND kind='tool_call'").get(dbaRun).n;
  assert.equal(dbaCalls, 0, "the DBA performed no tool calls");
  assert.equal(database.prepare("SELECT count(*) AS n FROM agent_sqlite_tables").get().n, 0, "no table exists");
  assert.equal(engine.get(1, dbaRun).state, "done");
  const [reply] = engine.chat(1, 10);
  assert.match(reply.reply, /I have created the `securities_tx` table/);
});
