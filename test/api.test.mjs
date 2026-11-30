import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildServer } from "../src/server.mjs";
import { loadConfig } from "../src/config.mjs";
import { createDsmAuth } from "../src/auth/dsm.mjs";
import { saveLocalAdmin } from "../src/auth/sessions.mjs";
import { initializeDataDirectory } from "../src/storage.mjs";
import { openDatabase } from "../src/db/database.mjs";
import { createAgentChat } from "../src/runs/chat.mjs";
import { createPersonalityFiles, personalityFiles } from "../src/personality/files.mjs";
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

test("agent archives round-trip all files, saved revisions, terminal logs and chat with a new owner and ID", async (t) => {
  const { app, dir } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const recipient = await login(app, "other");
  function withSession(headers) {
    return (method, url, payload) => app.inject({ method, url, headers, payload });
  }
  const source = withSession(owner);
  const target = withSession(recipient);
  const { id, owner_id } = (await source("POST", "/api/agents", {
    name: "Happy Singh", description: "Executive Assistant", task: "Coordinate my team.",
    model: "fixture", ifUnavailable: "wait", energy: { maxSteps: 6 },
  })).json();
  const store = createPersonalityFiles(dir);
  const saved = { id };
  for (const name of personalityFiles.slice(0, 5)) {
    const content = name === "energy" ? "maxSteps: 5\n" : `# ${name} · Café\n`;
    store.write(saved, name, content, store.get(saved, name).revision);
  }
  const earlierSoul = store.get(saved, "soul");
  store.write(saved, "soul", "Coordinate and ask specialists.\n", earlierSoul.revision);
  const history = "Oldest saved result\n" + "past entry\n".repeat(6500);
  writeFileSync(join(dir, "agents", String(id), "history.md"), history);
  const checkpoint = { messages: [{ role: "assistant", content: "The historical reply." }] };
  store.checkpoint({ id: 1, agent_id: id }, checkpoint);

  const db = openDatabase(join(dir, "lab-agents.sqlite"));
  t.after(() => db.close());
  const time = "2026-11-01T03:10:00.000Z";
  const logRun = db.prepare(`
    INSERT INTO runs(agent_id,owner_id,state,task,created_at,started_at,ended_at,resume_json)
    VALUES(?,?,?,?,?,?,?,?)
  `);
  const chat = createAgentChat(db);
  const finished = Number(logRun.run(id, owner_id, "done", "Previous question", time, time, time, JSON.stringify(checkpoint)).lastInsertRowid);
  chat.insert(finished, owner_id, id);
  db.prepare("INSERT INTO run_events(run_id,ts,kind,payload_json) VALUES(?,?,?,?)")
    .run(finished, time, "done", '{"result":"The historical reply."}');
  logRun.run(id, owner_id, "awaiting_approval", "Active work", time, time, null, "{}");

  const path = `/api/agents/${id}/export`;
  assert.equal((await app.inject(path)).statusCode, 401);
  assert.equal((await target("GET", path)).statusCode, 404);
  const download = await source("GET", path);
  assert.equal(download.statusCode, 200, download.body.slice(0, 200));
  assert.match(download.headers["content-disposition"], /attachment; filename="happy-singh-\d+\.lab-agent\.json"/);
  assert.equal(download.headers["cache-control"], "no-store");
  const archive = download.json();
  assert.equal(archive.files["history.md"], history);
  assert.deepEqual(Object.keys(archive.files), personalityFiles.map((name) => name + ".md"));
  assert.equal(archive.runs.length, 1);
  assert.equal(archive.runs[0].sourceId, finished);
  // The imported timestamp must survive even on a filesystem that rounds mtimes.
  archive.revisions["soul.md"][0].savedAt = "2026-11-01T03:10:00.123Z";
  assert.equal((await app.inject({ method: "POST", url: "/api/agents/import", headers: { cookie: recipient.cookie }, payload: archive })).statusCode, 403);

  const uploaded = await target("POST", "/api/agents/import", archive);
  assert.equal(uploaded.statusCode, 201, uploaded.body);
  const copy = uploaded.json();
  assert.notEqual(copy.id, id);
  assert.notEqual(copy.owner_id, owner_id);
  assert.equal(copy.config.description, "Executive Assistant");
  assert.equal(copy.config.task, "Coordinate my team.");
  assert.equal(copy.config.energy.maxSteps, 6);
  assert.deepEqual(copy.tools, []);
  assert.deepEqual((await target("GET", `/api/agents/${copy.id}/triggers`)).json(), []);
  const [turn] = (await target("GET", `/api/agents/${copy.id}/chat`)).json();
  assert.equal(turn.reply, "The historical reply.");
  assert.equal(turn.sentAt, time);
  assert.notEqual(turn.id, finished);
  const copiedRun = (await target("GET", `/api/runs/${turn.id}`)).json();
  assert.equal(copiedRun.archiveSourceId, finished);
  assert.deepEqual(copiedRun.approvals, []);
  assert.equal((await target("GET", `/api/runs/${turn.id}/events`)).json()[0].payload.result, turn.reply);
  assert.deepEqual((await target("GET", `/api/agents/${copy.id}/export`)).json(), archive);
  const next = (await target("POST", `/api/agents/${copy.id}/chat`, { message: "New question" })).json();
  assert.deepEqual(chat.history(copy.owner_id, copy.id, next.id), []);
  const reversions = (await target("GET", `/api/agents/${copy.id}/files/soul/versions`)).json();
  assert.ok(reversions.some(({ revision }) => revision === earlierSoul.revision));
});

test("invalid archives and failed writes leave the agent roster and files intact", async (t) => {
  const { app, dir } = appFixture(t, await fakeDsm(t));
  const headers = await login(app, "owner");
  const request = (method, url, payload) => app.inject({ method, url, headers, payload });
  const { id } = (await request("POST", "/api/agents", agent)).json();
  const archive = (await request("GET", `/api/agents/${id}/export`)).json();
  const before = readdirSync(join(dir, "agents"));
  const invalidFiles = { ...archive.files, "../file.md": "escape" };
  assert.equal((await request("POST", "/api/agents/import", { ...archive, files: invalidFiles })).statusCode, 400);
  assert.equal((await request("POST", "/api/agents/import", { ...archive, version: 2 })).statusCode, 400);
  const templateRun = {
    sourceId: 1, state: "done", task: "Past task", step: 1, error: null, chat: false, reply: "",
    createdAt: null, startedAt: null, endedAt: null, tokens: {}, events: [],
  };
  assert.equal((await request("POST", "/api/agents/import", {
    ...archive, runs: [{ ...templateRun, state: "running" }],
  })).statusCode, 400);
  assert.equal((await request("POST", "/api/agents/import", { ...archive, runs: [{
    ...templateRun, events: [{ ts: "2026-11-01T03:10:00.000Z", kind: "done", payload: { result: { text: "invalid" } } }],
  }] })).statusCode, 400);
  const db = openDatabase(join(dir, "lab-agents.sqlite"));
  t.after(() => db.close());
  db.exec("CREATE TRIGGER fail_restore BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
  const failed = await request("POST", "/api/agents/import", { ...archive, runs: [templateRun] });
  assert.equal(failed.statusCode, 500, failed.body);
  assert.deepEqual(readdirSync(join(dir, "agents")), before);
  assert.deepEqual((await request("GET", "/api/agents")).json().map((record) => record.id), [id]);
  db.exec("DROP TRIGGER fail_restore");
  assert.equal((await request("POST", "/api/agents/import", { ...archive, runs: [templateRun] })).statusCode, 201);
});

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

test("owners can delete unused tool setups or setups used only by archived agents", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  const request = (method, url, payload, headers = owner) => app.inject({ method, url, headers, payload });
  const clock = { type: "datetime", name: "Delete fixture", scope: {}, permission: "read" };
  const createSetup = async () => {
    const made = await request("POST", "/api/tools", clock);
    assert.equal(made.statusCode, 201, made.body);
    return made.json().id;
  };
  const toolId = await createSetup();
  const toolPath = `/api/tools/${toolId}`;
  const created = await request("POST", "/api/agents", { ...agent, toolIds: [toolId] });
  assert.equal(created.statusCode, 201, created.body);
  const agentPath = `/api/agents/${created.json().id}`;

  assert.equal((await request("DELETE", toolPath, undefined, other)).statusCode, 404);
  assert.equal((await request("DELETE", toolPath, undefined, { cookie: owner.cookie })).statusCode, 403);
  const inUse = await request("DELETE", toolPath);
  assert.equal(inUse.statusCode, 409, inUse.body);
  assert.equal(inUse.json().code, "in_use");
  assert.equal((await request("PUT", agentPath, { ...agent, toolIds: [] })).statusCode, 200);
  assert.equal((await request("DELETE", toolPath)).statusCode, 204);
  assert.equal((await request("DELETE", toolPath)).statusCode, 404);

  const archivedToolId = await createSetup();
  assert.equal((await request("PUT", agentPath, { ...agent, toolIds: [archivedToolId] })).statusCode, 200);
  assert.equal((await request("DELETE", agentPath)).statusCode, 204);
  assert.equal((await request("DELETE", `/api/tools/${archivedToolId}`)).statusCode, 204);
  assert.deepEqual((await request("GET", "/api/tools")).json(), []);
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

test("approval inbox requires a session and isolates queued decisions and standing grants by owner", async (t) => {
  const { app, dir } = appFixture(t, await fakeDsm(t));
  const owner = await login(app, "owner");
  const other = await login(app, "other");
  const { id, owner_id } = (await app.inject({ method: "POST", url: "/api/agents", headers: owner, payload: agent })).json();
  const db = openDatabase(join(dir, "lab-agents.sqlite"));
  t.after(() => db.close());
  const { lastInsertRowid: runId } = db.prepare(`
    INSERT INTO runs(agent_id,owner_id,state,task,created_at,resume_json)
    VALUES(?,?,'awaiting_approval','Fixture','now','{"approvalId":1}')
  `).run(id, owner_id);
  db.prepare("INSERT INTO approvals(id,run_id,proposal_json) VALUES(1,?,?)")
    .run(runId, JSON.stringify({ kind: "personality", name: "memory", content: "Fixture" }));
  db.prepare("INSERT INTO file_update_grants(id,owner_id,agent_id,mount_id,relative_path,created_at) VALUES(1,?,?,'test','report.md','now')")
    .run(owner_id, id);
  assert.equal((await app.inject("/api/approvals")).statusCode, 401);
  const inbox = await app.inject({ url: "/api/approvals", headers: owner });
  assert.equal(inbox.statusCode, 200);
  assert.equal(inbox.json().pending[0].runId, Number(runId));
  assert.equal(inbox.json().standing[0].path, "report.md");
  assert.deepEqual((await app.inject({ url: "/api/approvals", headers: other })).json(), { pending: [], standing: [] });
  const revoke = "/api/approvals/standing/1";
  assert.equal((await app.inject({ method: "DELETE", url: revoke, headers: other })).statusCode, 404);
  assert.equal((await app.inject({ method: "DELETE", url: revoke, headers: { cookie: owner.cookie } })).statusCode, 403);
  assert.equal((await app.inject({ method: "DELETE", url: revoke, headers: owner })).statusCode, 204);
  assert.deepEqual((await app.inject({ url: "/api/approvals", headers: owner })).json().standing, []);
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

test("an agent can save more than eight tools and keep its teammate", async (t) => {
  const { app } = appFixture(t, await fakeDsm(t));
  const headers = await login(app, "owner");
  const request = (method, url, payload) => app.inject({ method, url, headers, payload });
  const teammate = await request("POST", "/api/agents", agent);
  assert.equal(teammate.statusCode, 201, teammate.body);
  const teamIds = [teammate.json().id];
  const awareness = await request("POST", `/api/agents/${teamIds[0]}/triggers`, {
    kind: "agent_aware", enabled: true, spec: { mode: "question" },
  });
  assert.equal(awareness.statusCode, 201, awareness.body);

  const toolIds = [];
  for (let index = 0; index < 9; index++) {
    const tool = await request("POST", "/api/tools", {
      type: "datetime", name: `Clock ${index + 1}`, scope: {}, permission: "read",
    });
    assert.equal(tool.statusCode, 201, tool.body);
    toolIds.push(tool.json().id);
  }
  const profile = { name: "Database Administrator", task: "Use the configured tools", teamIds };
  const created = await request("POST", "/api/agents", { ...profile, toolIds: toolIds.slice(0, 7) });
  assert.equal(created.statusCode, 201, created.body);
  const path = `/api/agents/${created.json().id}`;
  const updated = await request("PUT", path, { ...profile, toolIds });
  assert.equal(updated.statusCode, 200, updated.body);
  const saved = (await request("GET", path)).json();
  assert.deepEqual(saved.config.teamIds, teamIds);
  assert.deepEqual(saved.tools.map(({ id }) => id), toolIds);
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
