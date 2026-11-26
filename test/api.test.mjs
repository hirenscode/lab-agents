import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
import { createDsmAuth } from "../src/auth/dsm.mjs";
import { saveLocalAdmin } from "../src/auth/sessions.mjs";
import { initializeDataDirectory } from "../src/storage.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { fakeHttp, requestText } from "../test-support/http.mjs";

async function fakeDsm(t, { verify = () => 0, inspected = [] } = {}) {
  return fakeHttp(t, async (request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.method === "GET") {
      response.end(JSON.stringify({ success: true, data: { "SYNO.API.Auth": { maxVersion: 7, path: "auth.cgi" } } }));
      return;
    }
    const params = new URLSearchParams(await requestText(request));
    inspected.push(params);
    const code = verify(params);
    response.end(JSON.stringify(code ? { success: false, error: { code } } : { success: true, data: { sid: "fake-sid" } }));
  });
}

function appFixture(t, dsm, extras = {}) {
  const dir = mkdtempSync(join(tmpdir(), "lab-api-"));
  const config = loadConfig({ DATA_DIR: dir, NODE_ENV: "test", DSM_URL: dsm, DSM_ADMIN_USERS: "owner", ...extras });
  const app = buildServer({ config });
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  return { app, dir };
}

async function login(app, username, options = {}) {
  const res = await app.inject({ method: "POST", url: "/api/login", payload: { username, password: "test-password-only", ...options } });
  assert.equal(res.statusCode, 200, res.body);
  return { cookie: res.headers["set-cookie"].split(";")[0], "x-csrf-token": res.json().csrfToken };
}
const agent = { name: "Clock", task: "Say the time" };

test("DSM discovery uses the highest version, sends OTP and maps authentication failures", async (t) => {
  const inspected = [];
  const endpoint = await fakeDsm(t, { inspected, verify: (form) => Number(form.get("account")) });
  const auth = createDsmAuth(endpoint);
  await auth.verify({ username: "0", password: "fixture", otp: "123456" });
  assert.equal(inspected[0].get("version"), "7");
  assert.equal(inspected[0].get("otp_code"), "123456");
  assert.equal(inspected[0].get("session"), "LabAgents");
  for (const [number, code] of Object.entries({
    400: "bad_credentials", 401: "account_disabled", 402: "account_denied", 403: "otp_required",
    404: "otp_wrong", 406: "otp_enforced", 407: "ip_blocked",
  })) {
    await assert.rejects(auth.verify({ username: number, password: "fixture" }), { code });
  }
});

test("API isolates tools, agents, runs and kills, and checks CSRF on all mutations", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  assert.equal((await app.inject("/api/agents")).statusCode, 401);
  assert.equal((await app.inject({ method: "POST", url: "/api/agents", headers: { cookie: owner.cookie }, payload: agent })).statusCode, 403);
  const tool = await app.inject({ method: "POST", url: "/api/tools", headers: owner,
    payload: { type: "datetime", name: "Clock", scope: {}, permission: "read" } });
  assert.equal(tool.statusCode, 201);
  const created = await app.inject({ method: "POST", url: "/api/agents", headers: owner,
    payload: { ...agent, toolIds: [tool.json().id] } });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().id;
  for (const [method, url] of [["GET", `/api/agents/${id}`], ["POST", `/api/agents/${id}/runs`], ["DELETE", `/api/tools/${tool.json().id}`]]) {
    assert.equal((await app.inject({ method, url, headers: other })).statusCode, 404);
  }
  assert.deepEqual((await app.inject({ url: "/api/agents", headers: other })).json(), []);
  const spawned = await app.inject({ method: "POST", url: `/api/agents/${id}/runs`, headers: owner });
  assert.equal(spawned.statusCode, 201, spawned.body);
  const run = spawned.json().id;
  assert.equal((await app.inject({ url: `/api/runs/${run}`, headers: other })).statusCode, 404);
  assert.deepEqual((await app.inject({ url: `/api/runs/${run}`, headers: owner })).json().conversation, []);
  assert.equal((await app.inject({ url: `/api/runs/${run}/events`, headers: other })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: `/api/runs/${run}/kill`, headers: other })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: `/api/runs/${run}/kill`, headers: owner })).json().state, "killed");
  assert.equal((await app.inject({ method: "POST", url: "/api/brains", headers: other, payload: {} })).statusCode, 403);
});

test("Agent Message tool setup requires a receiving agent owned by the signed-in user", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  const receiver = await app.inject({ method: "POST", url: "/api/agents", headers: owner, payload: agent });
  assert.equal(receiver.statusCode, 201, receiver.body);
  const agentId = receiver.json().id;
  const createTool = (headers) => app.inject({ method: "POST", url: "/api/tools", headers,
    payload: { type: "agent_message", name: "Ask Clock", scope: { agentId }, permission: "read" } });
  assert.equal((await createTool(owner)).json().code, "agent_message_denied");
  const awareness = await app.inject({ method: "POST", url: `/api/agents/${agentId}/triggers`, headers: owner,
    payload: { kind: "agent_aware", spec: { mode: "question" }, enabled: true } });
  assert.equal(awareness.statusCode, 201, awareness.body);
  const created = await createTool(owner);
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json().scope.agentId, agentId);
  const denied = await createTool(other);
  assert.equal(denied.statusCode, 400, denied.body);
  assert.equal(denied.json().code, "agent_message_denied");
});

test("local admin uses a scrypt credential with an HttpOnly session and can sign out", async (t) => {
  const { app, dir } = appFixture(t);
  const db = openDatabase(initializeDataDirectory(dir));
  await saveLocalAdmin(db, "fallback", "test-password-only");
  assert.notEqual(db.prepare("SELECT password_hash FROM local_admins").get().password_hash, "test-password-only");
  db.close();
  const res = await app.inject({ method: "POST", url: "/api/login", payload: { username: "fallback", password: "test-password-only", provider: "local" } });
  assert.equal(res.statusCode, 200, res.body);
  assert.match(res.headers["set-cookie"], /HttpOnly; SameSite=Strict/);
  assert.equal(res.json().user.role, "admin");
  const headers = { cookie: res.headers["set-cookie"].split(";")[0], "x-csrf-token": res.json().csrfToken };
  assert.equal((await app.inject({ method: "POST", url: "/api/logout", headers })).statusCode, 204);
  assert.equal((await app.inject({ url: "/api/session", headers })).statusCode, 401);
});

test("login rate limit and cross-origin login reject invalid requests", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t, { verify: () => 400 }));
  const attempt = { method: "POST", url: "/api/login", payload: { username: "one", password: "bad" } };
  assert.equal((await app.inject({ ...attempt, headers: { origin: "https://other.invalid" } })).statusCode, 403);
  for (let i = 0; i < 5; i++) assert.equal((await app.inject(attempt)).statusCode, 401);
  assert.equal((await app.inject(attempt)).statusCode, 429);
});

test("chat and team membership stay within the signed-in agent owner's account", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  const create = (headers, payload) => app.inject({ method: "POST", url: "/api/agents", headers, payload });
  const market = await create(owner, { name: "MarketWatcher", task: "Check closing prices" });
  const marketId = market.json().id;
  assert.equal((await create(owner, { ...agent, teamIds: [marketId] })).json().code, "agent_message_denied");
  const awareness = await app.inject({ method: "POST", url: `/api/agents/${marketId}/triggers`, headers: owner,
    payload: { kind: "agent_aware", enabled: true, spec: { mode: "question" } } });
  assert.equal(awareness.statusCode, 201, awareness.body);
  assert.equal((await create(other, { ...agent, teamIds: [marketId] })).json().code, "agent_message_denied");
  const saved = await create(owner, { name: "Executive Assistant", task: "Coordinate the team", teamIds: [marketId] });
  assert.equal(saved.statusCode, 201, saved.body);
  assert.deepEqual(saved.json().config.teamIds, [marketId]);

  const chat = `/api/agents/${saved.json().id}/chat`;
  const send = (headers) => app.inject({ method: "POST", url: chat, headers, payload: { message: "Check NVDA" } });
  assert.equal((await send(other)).statusCode, 404);
  assert.equal((await send({ cookie: owner.cookie })).statusCode, 403);
  assert.equal((await app.inject({ url: chat, headers: other })).statusCode, 404);
  assert.deepEqual((await app.inject({ url: chat, headers: owner })).json(), []);
  const turn = await send(owner);
  assert.equal(turn.statusCode, 201, turn.body);
  assert.equal((await send(owner)).statusCode, 409);
  const [entry] = (await app.inject({ url: chat, headers: owner })).json();
  assert.equal(entry.message, "Check NVDA");
  assert.equal(entry.sentAt, turn.json().sentAt);
  assert.equal(new Date(entry.sentAt).toISOString(), entry.sentAt);
  assert.equal(entry.repliedAt, null);
  const current = await app.inject({ url: `/api/agents/${saved.json().id}`, headers: owner });
  assert.equal(current.json().config.task, "Coordinate the team");
});

test("owners can share and revise a skill across their agents, and archive or restore it", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  const draft = { name: "Daily close", description: "Report the close", instructions: "1. Verify the trading date." };
  const ask = (headers, method, url, payload) => app.inject({ headers, method, url, payload });

  assert.equal((await ask({ cookie: owner.cookie }, "POST", "/api/skills", draft)).statusCode, 403);
  assert.equal((await ask(owner, "POST", "/api/skills", { ...draft, instructions: "" })).statusCode, 400);
  const made = await ask(owner, "POST", "/api/skills", draft);
  assert.equal(made.statusCode, 201, made.body);
  const skill = made.json();
  const route = `/api/skills/${skill.id}`;
  assert.deepEqual(await ask(other, "GET", "/api/skills").then((res) => res.json()), []);
  for (const [verb, url, payload] of [["GET", route], ["PUT", route, { ...draft, revision: 1 }], ["POST", route + "/archive"]]) {
    assert.equal((await ask(other, verb, url, payload)).statusCode, 404);
  }
  const catalog = (await ask(owner, "GET", "/api/skills")).json();
  assert.equal(catalog[0].instructions, undefined);
  assert.equal((await ask(owner, "GET", route)).json().instructions, draft.instructions);

  const attach = { ...agent, skillIds: [skill.id] };
  assert.equal((await ask(other, "POST", "/api/agents", attach)).statusCode, 400);
  const alpha = (await ask(owner, "POST", "/api/agents", attach)).json();
  const beta = (await ask(owner, "POST", "/api/agents", { ...attach, name: "Second" })).json();
  assert.deepEqual(alpha.skillIds, [skill.id]);
  assert.deepEqual(beta.skillIds, [skill.id]);
  const saved = await ask(owner, "PUT", route, { ...draft, instructions: "Use the official close.", revision: skill.revision });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().revision, 2);
  assert.equal((await ask(owner, "PUT", route, { ...draft, revision: 1 })).statusCode, 409);
  const alphaRoute = `/api/agents/${alpha.id}`;
  assert.deepEqual((await ask(owner, "PUT", alphaRoute, agent)).json().skillIds, [skill.id]);

  assert.equal((await ask(owner, "POST", route + "/archive")).json().archived, true);
  assert.equal((await ask(owner, "POST", "/api/agents", attach)).statusCode, 400);
  assert.deepEqual((await ask(owner, "GET", alphaRoute)).json().skillIds, [skill.id]);
  assert.equal((await ask(owner, "POST", route + "/restore")).json().archived, false);
  assert.deepEqual((await ask(owner, "PUT", alphaRoute, { ...agent, skillIds: [] })).json().skillIds, []);
  assert.deepEqual((await ask(owner, "GET", `/api/agents/${beta.id}`)).json().skillIds, [skill.id]);
});

test("recent agent messages expose only the signed-in owner's latest exchanges and run links", async (t) => {
  const { app, dir } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  const database = openDatabase(initializeDataDirectory(dir));
  const addAgent = database.prepare("INSERT INTO agents(owner_id,name,config_json,created_at) VALUES(?,?,?,'2026-11-26')");
  const addRun = database.prepare(`
    INSERT INTO runs(agent_id,owner_id,state,task,created_at) VALUES(?,?,'done','fixture private body',?)
  `);
  const workflow = database.prepare("INSERT INTO agent_message_workflows VALUES(?,0,0)");
  const exchange = database.prepare(`
    INSERT INTO agent_messages(owner_id,root_run_id,parent_run_id,child_run_id,mode,input_web)
    VALUES(?,?,?,?,'question',0)
  `);
  function addExchanges(username, names, count) {
    const { id } = database.prepare("SELECT id FROM users WHERE dsm_username=?").get(username);
    const descriptions = ["Team lead", "Specialist"];
    const [source, target] = names.map((name, index) =>
      Number(addAgent.run(id, name, JSON.stringify({ description: descriptions[index] })).lastInsertRowid));
    const rows = [];
    for (let index = 0; index < count; index++) {
      const sentAt = new Date(Date.UTC(2026, 10, 26, 0, index)).toISOString();
      const senderRunId = Number(addRun.run(source, id, sentAt).lastInsertRowid);
      const receiverRunId = Number(addRun.run(target, id, sentAt).lastInsertRowid);
      workflow.run(senderRunId);
      const messageId = Number(exchange.run(id, senderRunId, senderRunId, receiverRunId).lastInsertRowid);
      rows.push({ id: messageId, senderId: source, senderName: names[0], receiverId: target, receiverName: names[1],
        senderDescription: descriptions[0], receiverDescription: descriptions[1],
        senderRunId, receiverRunId, sentAt, state: "done", mode: "question" });
    }
    return rows.reverse().slice(0, 40);
  }
  try {
    const ownRows = addExchanges("owner", ["Assistant", "MarketWatcher"], 42);
    const otherRows = addExchanges("other", ["Other assistant", "Other worker"], 2);
    const url = "/api/agent-messages/recent";
    assert.equal((await app.inject(url)).statusCode, 401);
    assert.deepEqual((await app.inject({ url, headers: owner })).json(), ownRows);
    assert.deepEqual((await app.inject({ url, headers: other })).json(), otherRows);
  } finally { database.close(); }
});
