import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { saveLocalAdmin } from "../src/auth/sessions.mjs";
import { loadConfig } from "../src/config.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { buildServer } from "../src/server.mjs";
import { initializeDataDirectory } from "../src/storage.mjs";
import { waitFor } from "../test-support/wait.mjs";

const fixturePassword = "test-sqlite-workflow-only";
const schema = [
  { name: "trade_id", type: "TEXT", required: true, unique: true },
  { name: "instrument", type: "TEXT", required: true },
  { name: "quantity", type: "TEXT", required: true },
];
const fields = [
  { column: "trade_id", value: "47652696" },
  { column: "instrument", value: "BTC" },
  { column: "quantity", value: "0.25000000" },
];
const calls = {
  "create securities": { name: "securities", columns: schema },
  "create operating": { name: "operating", columns: [{ name: "description", type: "TEXT" }] },
  insert: { operation: "insert", values: fields },
  update: { operation: "update", rowId: 1, values: [{ column: "quantity", value: "0.20000000" }] },
  read: { filters: [{ column: "instrument", operator: "eq", value: "BTC" }] },
  delete: { operation: "delete", rowId: 1 },
  drop: {},
};

function fixtureBrain() {
  return {
    models: async () => ["fixture"],
    capabilities: async () => ["tools"],
    async chat({ messages, tools }) {
      const response = (message) => ({ message, usage: { prompt: 1, output: 1 } });
      const last = messages.at(-1);
      if (last.role === "tool") {
        const result = JSON.parse(last.content);
        return response({ content: result.rows ? `Found ${result.rows.length} row(s)` : result.decision });
      }
      const config = tools.find(({ function: tool }) => /^tool_[0-9]+$/.test(tool.name));
      return response({ tool_calls: [{ function: { name: config.function.name, arguments: calls[last.content] } }] });
    },
  };
}

test("from Chat, an owner creates separate SQLite tables, manages rows and scopes tools to one table", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "lab-sqlite-api-"));
  const path = initializeDataDirectory(directory);
  const initial = openDatabase(path);
  for (const user of ["owner", "other"]) await saveLocalAdmin(initial, user, fixturePassword);
  initial.exec("INSERT INTO brains(id,name,url,priority) VALUES(1,'Fixture','http://127.0.0.1:11434',1)");
  initial.close();
  const app = buildServer({ config: loadConfig({ NODE_ENV: "test", DATA_DIR: directory }), brainClientFactory: fixtureBrain });
  const sql = new DatabaseSync(path, { readOnly: true });
  t.after(async () => { sql.close(); await app.close(); rmSync(directory, { recursive: true, force: true }); });

  async function signedIn(username) {
    const login = await app.inject({ method: "POST", url: "/api/login", payload: {
      provider: "local", username, password: fixturePassword,
    } });
    assert.equal(login.statusCode, 200, login.body);
    const headers = { cookie: login.headers["set-cookie"].split(";")[0], "x-csrf-token": login.json().csrfToken };
    return async (method, url, payload, status = 200) => {
      const result = await app.inject({ method, url: "/api" + url, headers, payload });
      assert.equal(result.statusCode, status, result.body);
      return result.json();
    };
  }

  const owner = await signedIn("owner");
  const other = await signedIn("other");
  const createTool = (request, type, permission, scope) =>
    request("POST", "/tools", { type, name: type, permission, scope }, 201);
  const createAgent = (name, tool) =>
    owner("POST", "/agents", { name, task: "Work with the managed SQLite tables", toolIds: [tool.id] }, 201);
  const send = (agent, message) => owner("POST", `/agents/${agent.id}/chat`, { message }, 201);
  const pending = (run) => waitFor(async () =>
    (await owner("GET", "/approvals")).pending.find(({ chatRunId }) => chatRunId === run.id), 6000);
  const done = (run) => waitFor(async () => {
    const result = await owner("GET", `/runs/${run.id}`);
    assert.notEqual(result.state, "failed", result.error);
    return result.state === "done";
  }, 6000);
  const decide = (approval, decision) => owner("POST", `/runs/${approval.runId}/approvals/${approval.id}`, { decision });

  const creator = await createAgent("Table creator", await createTool(owner, "sqlite_table_creator", "propose", {}));
  for (const name of ["securities", "operating"]) {
    const run = await send(creator, "create " + name);
    const approval = await pending(run);
    assert.equal(approval.proposal.schema.name, name);
    assert.equal(sql.prepare("SELECT name FROM sqlite_schema WHERE name=?").get(name), undefined);
    await decide(approval, "approved");
    await done(run);
  }
  const tables = await owner("GET", "/sqlite-tables");
  assert.deepEqual(tables.map(({ name }) => name), ["operating", "securities"]);
  assert.deepEqual(await other("GET", "/sqlite-tables"), []);
  const securities = { tableId: tables.find(({ name }) => name === "securities").id };
  await other("POST", "/tools", { type: "sqlite_reader", name: "Reader", permission: "read", scope: securities }, 404);

  const logger = await createAgent("Securities log", await createTool(owner, "sqlite_log", "propose", securities));
  const reader = await createAgent("Securities reader", await createTool(owner, "sqlite_reader", "read", securities));
  const readSql = () => sql.prepare("SELECT * FROM securities").all();
  for (const [operation, decision, expected] of [
    ["insert", "approved", "0.25000000"], ["update", "rejected", "0.25000000"],
    ["update", "approved", "0.20000000"], ["delete", "approved", undefined],
  ]) {
    const run = await send(logger, operation);
    const approval = await pending(run);
    const before = readSql();
    assert.equal(approval.proposal.operation, operation);
    await decide(approval, decision);
    await done(run);
    assert.equal(readSql()[0]?.quantity, expected);
    if (decision === "rejected") assert.deepEqual(readSql(), before);
    if (operation === "insert") {
      const lookup = await send(reader, "read");
      await done(lookup);
      const chat = await owner("GET", `/agents/${reader.id}/chat`);
      assert.equal(chat.at(-1).reply, "Found 1 row(s)");
    }
  }

  const dropper = await createAgent("Securities dropper", await createTool(owner, "sqlite_table_dropper", "propose", securities));
  const drop = await send(dropper, "drop");
  const scope = await pending(drop);
  assert.equal(scope.proposal.rowCount, 0);
  await decide(scope, "approved");
  await done(drop);
  assert.deepEqual((await owner("GET", "/sqlite-tables")).map(({ name }) => name), ["operating"]);
  assert.equal(sql.prepare("SELECT count(*) AS count FROM operating").get().count, 0);
});
