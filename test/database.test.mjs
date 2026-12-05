import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { openDatabase, SCHEMA_VERSION } from "../src/db/database.mjs";
import { MigrationError } from "../src/errors.mjs";
import { initializeDataDirectory } from "../src/storage.mjs";
import { applySqliteTableProposal, proposeCreateTable } from "../src/tools/sqlite-tables.mjs";
import { fakeClock } from "../test-support/fake-clock.mjs";

function makeDataDir(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "lab-agents-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

function tables(database) {
  return database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all().map(({ name }) => name);
}

function openAtVersion(path, maxVersion) {
  const db = new DatabaseSync(path);
  const dir = new URL("../src/db/migrations/", import.meta.url);
  const files = readdirSync(dir).filter((name) => /^\d{3}-.*[.]sql$/.test(name)).sort().slice(0, maxVersion);
  db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT");
  const record = db.prepare("INSERT INTO schema_version VALUES (?, '2026-01-01')");
  for (const [index, filename] of files.entries()) {
    db.exec(readFileSync(new URL(filename, dir), "utf8"));
    record.run(index + 1);
  }
  return db;
}

test("migration creates the data layout and survives restart without reapplying", (t) => {
  const dataDir = makeDataDir(t);
  const path = initializeDataDirectory(dataDir);
  assert.ok(existsSync(join(dataDir, "agents")));
  assert.equal(path, join(dataDir, "lab-agents.sqlite"));

  const clock = fakeClock();
  const appliedAt = clock.now().toISOString();
  const database = openDatabase(path, clock.now);
  try {
    assert.deepEqual(tables(database), [
      "agent_chat_turns", "agent_message_workflows", "agent_messages", "agent_skills", "agent_sqlite_tables", "agent_tools", "agent_written_files", "agents", "approvals", "audit_log", "brains", "duplicate_hashes", "file_update_grants", "local_admins", "run_effects", "run_events",
      "runs", "schema_version", "sessions", "skills", "sqlite_sequence", "tool_instances", "triggers", "users",
    ]);
    database.prepare("INSERT INTO users (dsm_username, role, created_at) VALUES (?, ?, ?)")
      .run("owner", "user", appliedAt);
  } finally {
    database.close();
  }

  clock.advance(1_000);
  const reopened = openDatabase(initializeDataDirectory(dataDir), clock.now);
  try {
    const versions = reopened.prepare("SELECT version, applied_at FROM schema_version").all();
    assert.equal(versions.length, SCHEMA_VERSION);
    assert.equal(versions[0].version, 1);
    assert.equal(versions[0].applied_at, appliedAt);
    assert.equal(reopened.prepare("SELECT dsm_username FROM users").get().dsm_username, "owner");
  } finally {
    reopened.close();
  }
});

test("upgrading to Agent Aware preserves existing triggers, runs, events and approvals", (t) => {
  const path = join(makeDataDir(t), "old.sqlite");
  const prior = new DatabaseSync(path);
  const migrations = new URL("../src/db/migrations/", import.meta.url);
  const oldFiles = readdirSync(migrations).filter((name) => /^00[1-5]-.*[.]sql$/.test(name)).sort();
  prior.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT");
  const record = prior.prepare("INSERT INTO schema_version VALUES (?, '2026-01-01')");
  for (const [index, filename] of oldFiles.entries()) {
    prior.exec(readFileSync(new URL(filename, migrations), "utf8"));
    record.run(index + 1);
  }
  prior.exec(`
    INSERT INTO users (id, dsm_username, role, created_at) VALUES (7, 'owner', 'user', '2026-01-01');
    INSERT INTO agents (id, owner_id, name, created_at) VALUES (8, 7, 'Existing agent', '2026-01-01');
    INSERT INTO triggers (id, agent_id, kind, spec_json) VALUES (9, 8, 'schedule', '{}');
    INSERT INTO runs (id, agent_id, owner_id, state, trigger_id, occurrence)
      VALUES (10, 8, 7, 'awaiting_approval', 9, '2026-01-02');
    INSERT INTO run_events (id, run_id, ts, kind, payload_json)
      VALUES (11, 10, '2026-01-02', 'awaiting_approval', '{}');
    INSERT INTO approvals (id, run_id, proposal_json) VALUES (12, 10, '{}');
  `);
  prior.close();

  const upgraded = openDatabase(path);
  try {
    assert.deepEqual(upgraded.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(upgraded.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
    assert.equal(upgraded.prepare("SELECT max(version) AS version FROM schema_version").get().version, SCHEMA_VERSION);
    assert.equal(upgraded.prepare("SELECT kind FROM triggers WHERE id=9").get().kind, "schedule");
    assert.equal(upgraded.prepare("SELECT trigger_id FROM runs WHERE id=10").get().trigger_id, 9);
    assert.equal(upgraded.prepare("SELECT state FROM runs WHERE id=10").get().state, "awaiting_approval");
    assert.equal(upgraded.prepare("SELECT run_id FROM run_events WHERE id=11").get().run_id, 10);
    assert.equal(upgraded.prepare("SELECT run_id FROM approvals WHERE id=12").get().run_id, 10);
    upgraded.exec("INSERT INTO triggers (agent_id, kind, spec_json) VALUES (8, 'agent_aware', '{}')");
    assert.throws(() => upgraded.exec("INSERT INTO triggers (agent_id, kind, spec_json) VALUES (8, 'agent_aware', '{}')"), /UNIQUE/);
  } finally {
    upgraded.close();
  }
});

test("retiring the old ledger setups closes pending writes and preserves history and other tools", (t) => {
  const path = join(makeDataDir(t), "legacy.sqlite");
  const prior = openAtVersion(path, 13);
  prior.exec(`
    INSERT INTO users (id,dsm_username,role,created_at) VALUES (1,'owner','user','now');
    INSERT INTO agents (id,owner_id,name,created_at) VALUES (1,1,'Bookkeeper','now');
    INSERT INTO tool_instances (id,owner_id,type,name,scope_json,permission,created_at) VALUES
      (1,1,'sqlite_ledger','Old writer','{"ledger":"securities"}','propose','now'),
      (2,1,'sqlite_ledger_reader','Old reader','{"ledger":"securities"}','read','now'),
      (3,1,'sqlite_table_creator','Creator','{}','propose','now');
    INSERT INTO agent_tools (agent_id,tool_instance_id,owner_id) VALUES (1,1,1),(1,2,1),(1,3,1);
    INSERT INTO runs (id,agent_id,owner_id,state,resume_json) VALUES
      (1,1,1,'awaiting_approval','{"approvalId":1}'),(2,1,1,'done','{}'),
      (3,1,1,'awaiting_approval','{"approvalId":3}');
    INSERT INTO approvals (id,run_id,status,proposal_json) VALUES
      (1,1,'pending','{"kind":"ledger_transaction"}'),(2,2,'approved','{"kind":"ledger_transaction"}'),
      (3,3,'pending','{"kind":"sqlite_create_table"}');
  `);
  prior.close();

  const next = openDatabase(path);
  try {
    assert.deepEqual(next.prepare("SELECT id FROM tool_instances").all().map(({ id }) => id), [3]);
    assert.deepEqual(next.prepare("SELECT tool_instance_id FROM agent_tools").all().map(({ tool_instance_id }) => tool_instance_id), [3]);
    assert.deepEqual(next.prepare("SELECT state FROM runs ORDER BY id").all().map(({ state }) => state),
      ["failed", "done", "awaiting_approval"]);
    assert.match(next.prepare("SELECT error FROM runs WHERE id=1").get().error, /legacy SQLite ledger tool was retired/);
    assert.equal(next.prepare("SELECT kind FROM run_events WHERE run_id=1").get().kind, "failed");
    assert.deepEqual(next.prepare("SELECT status FROM approvals ORDER BY id").all().map(({ status }) => status),
      ["rejected", "approved", "pending"]);
    assert.deepEqual(next.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    next.close();
  }
});

test("the legacy ledger table is removed while independent tables and approval history survive", (t) => {
  const path = join(makeDataDir(t), "ledger-cutover.sqlite");
  const prior = openAtVersion(path, 14);
  prior.exec(`
    INSERT INTO users (id,dsm_username,role,created_at) VALUES (1,'owner','user','now');
    INSERT INTO agents (id,owner_id,name,created_at) VALUES (1,1,'Bookkeeper','now');
    INSERT INTO runs (id,agent_id,owner_id,state) VALUES (1,1,1,'done');
    INSERT INTO approvals (id,run_id,status,proposal_json) VALUES (1,1,'approved','{"kind":"ledger_transaction"}');
    INSERT INTO ledger_transactions (owner_id,agent_id,approval_id,ledger,occurred_on,amount_minor,currency,
      description,category,reference,recorded_at) VALUES (1,1,1,'operating','2026-11-29',25,'USD','Fixture','','','now');
  `);
  const proposal = proposeCreateTable(prior, { name: "operating", columns: [{ name: "memo", type: "TEXT" }] });
  applySqliteTableProposal(prior, 1, proposal, () => new Date("2026-11-30"));
  prior.exec("INSERT INTO operating(memo) VALUES ('kept')");
  prior.close();
  const upgraded = openDatabase(path);
  try {
    assert.equal(tables(upgraded).includes("ledger_transactions"), false);
    assert.equal(upgraded.prepare("SELECT memo FROM operating").get().memo, "kept");
    assert.equal(upgraded.prepare("SELECT status FROM approvals WHERE id=1").get().status, "approved");
    assert.deepEqual(upgraded.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    upgraded.close();
  }
});

test("database rejects agent tools and runs assigned to a different owner", () => {
  const database = openDatabase(":memory:");
  try {
    database.exec(`
      INSERT INTO users (id, dsm_username, role, created_at)
        VALUES (1, 'first', 'user', '2026-01-01'), (2, 'second', 'user', '2026-01-01');
      INSERT INTO agents (id, owner_id, name, created_at) VALUES (1, 1, 'First agent', '2026-01-01');
      INSERT INTO tool_instances (id, owner_id, type, name, scope_json, permission, created_at)
        VALUES (1, 1, 'datetime', 'Clock', '{}', 'read', '2026-01-01'),
               (2, 2, 'datetime', 'Other clock', '{}', 'read', '2026-01-01');
    `);
    const addTool = database.prepare("INSERT INTO agent_tools (agent_id, tool_instance_id, owner_id) VALUES (1, ?, ?)");
    addTool.run(1, 1);
    assert.throws(() => addTool.run(2, 1), /FOREIGN KEY constraint failed/);
    assert.throws(() => addTool.run(2, 2), /FOREIGN KEY constraint failed/);

    const addRun = database.prepare("INSERT INTO runs (agent_id, owner_id) VALUES (1, ?) RETURNING state");
    assert.equal(addRun.get(1).state, "queued");
    assert.throws(() => addRun.get(2), /FOREIGN KEY constraint failed/);
  } finally {
    database.close();
  }
});

test("a failed migration rolls back its schema and version record together", (t) => {
  const path = join(makeDataDir(t), "conflict.sqlite");
  const existing = new DatabaseSync(path);
  existing.exec("CREATE TABLE agents (id INTEGER PRIMARY KEY)");
  existing.close();

  assert.throws(() => openDatabase(path), MigrationError);
  const inspected = new DatabaseSync(path);
  try {
    assert.deepEqual(tables(inspected), ["agents"]);
  } finally {
    inspected.close();
  }
});

test("a newer schema version is rejected without changing its history", (t) => {
  const path = join(makeDataDir(t), "newer.sqlite");
  const database = openDatabase(path);
  database.prepare("INSERT INTO schema_version VALUES (?, '2026-01-01')").run(SCHEMA_VERSION + 1);
  database.close();

  assert.throws(() => openDatabase(path), {
    name: MigrationError.name,
    message: "Unsupported schema_version history",
  });
  const inspected = new DatabaseSync(path);
  try {
    assert.equal(inspected.prepare("SELECT max(version) AS version FROM schema_version").get().version, SCHEMA_VERSION + 1);
  } finally {
    inspected.close();
  }
});

test("migration 016 adds run_effects and backfills historical run outcomes", (t) => {
  const path = join(makeDataDir(t), "pre-effects.sqlite");
  const prior = openAtVersion(path, 15);
  prior.exec(`
    INSERT INTO users (id, dsm_username, role, created_at) VALUES (1, 'owner', 'user', '2026-01-01');
    INSERT INTO agents (id, owner_id, name, created_at) VALUES (1, 1, 'Sender', '2026-01-01'), (2, 1, 'Worker', '2026-01-01');
    INSERT INTO runs (id, agent_id, owner_id, state) VALUES
      (1, 1, 1, 'done'),
      (2, 2, 1, 'done'),
      (3, 2, 1, 'done'),
      (4, 2, 1, 'awaiting_approval'),
      (5, 2, 1, 'failed');
    INSERT INTO approvals (id, run_id, proposal_json, status) VALUES
      (1, 1, '{"kind":"sqlite_create_table"}', 'approved'),
      (2, 4, '{"kind":"sqlite_create_table"}', 'pending');
    INSERT INTO agent_message_workflows (root_run_id, web_access, file_changes) VALUES (1, 0, 0);
    INSERT INTO agent_messages (owner_id, root_run_id, parent_run_id, child_run_id, mode, input_web) VALUES
      (1, 1, 1, 2, 'question', 0),
      (1, 1, 1, 3, 'task', 0);
  `);
  prior.close();

  const upgraded = openDatabase(path);
  try {
    const rows = upgraded.prepare("SELECT id, outcome FROM runs ORDER BY id").all();
    assert.deepEqual(rows.map(({ id, outcome }) => [id, outcome]), [
      [1, "completed"],
      [2, "answered"],
      [3, "no_action"],
      [4, "awaiting_approval"],
      [5, "failed"],
    ]);
  } finally {
    upgraded.close();
  }
});
