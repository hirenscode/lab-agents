import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/db/database.mjs";
import { createPathGuard } from "../src/safety/path-guard.mjs";
import { applySqliteTableProposal, proposeCreateTable } from "../src/tools/sqlite-tables.mjs";
import { createToolRegistry, assertToolMix, describeActionTools } from "../src/tools/registry.mjs";

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "lab-tools-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  mkdirSync(join(dataDir, "docs"));
  writeFileSync(join(dataDir, "docs", "letter.txt"), "test");
  writeFileSync(join(dataDir, "docs", "copy.txt"), "copy");
  mkdirSync(join(dataDir, "docs", "@eaDir"));
  writeFileSync(join(dataDir, "docs", "@eaDir", "ignored.txt"), "test");
  const pathGuard = createPathGuard([
    { id: "data", directory: dataDir, mode: "write" },
    { id: "readonly", directory: dataDir, mode: "read" },
  ]);
  const web = [];
  const registry = createToolRegistry({
    dataDir, pathGuard, now: () => new Date("2026-01-01T00:00:00Z"),
    async fetchAllowed(url, options) {
      web.push({ url, allowed: options.allowedDomains });
      return { statusCode: 200, body: Buffer.from("result") };
    },
  });
  const fs = { mountId: "data", folder: "docs" };
  const tool = (type, scope = {}, permission = "read") => ({ type, scope, name: type, permission });
  return { registry, dataDir, fs, tool, web };
}

test("tool registry exposes versioned types and validates scopes and arguments", async (t) => {
  const { registry, fs, tool } = fixture(t);
  assert.deepEqual(registry.list().map(({ id }) => id), ["datetime", "disk_status", "file_reader", "file_writer", "sqlite_table_creator", "sqlite_table_dropper", "sqlite_log", "sqlite_reader", "portfolio_close", "web_fetch", "web_search", "weather", "dup_finder", "file_mover", "agent_message", "history_search", "personality_proposal"]);
  assert.ok(registry.list().every(({ version }) => version === 1));
  assert.throws(() => registry.instance(tool("unknown")));
  assert.throws(() => registry.instance(tool("file_reader", { ...fs, folder: "../" })));
  assert.throws(() => registry.instance(tool("file_reader", { mountId: "foreign" })));
  assert.throws(() => registry.instance(tool("file_mover", fs)));
  assert.match(registry.definition({ ...tool("file_reader", fs), id: 3 }).function.description, /data\/docs/);
  await assert.rejects(registry.run(tool("file_reader", fs), { path: "letter.txt", extra: true }));
  assert.throws(() => assertToolMix([tool("web_fetch"), tool("file_mover", fs, "propose")]));
  assert.doesNotThrow(() => assertToolMix(Array.from({ length: 9 }, () => tool("datetime"))));
});

test("static tools return the current time and data disk space", async (t) => {
  const { registry, tool } = fixture(t);
  assert.equal((await registry.run(tool("datetime"), { timeZone: "America/Los_Angeles" })).utc, "2026-01-01T00:00:00.000Z");
  assert.ok(BigInt((await registry.run(tool("disk_status"), {})).totalBytes) > 0n);
});

test("file reader is bounded and mover creates an approval proposal only", async (t) => {
  const { registry, fs, tool, dataDir } = fixture(t);
  writeFileSync(join(dataDir, "docs", "long.txt"), "x".repeat(4020));
  const { text, truncated } = await registry.run(tool("file_reader", fs), { path: "long.txt" });
  assert.equal(text.length, 4000);
  assert.equal(truncated, true);
  await assert.rejects(registry.run(tool("file_reader", fs), { path: "../secret" }));
  const { proposal } = await registry.run(tool("file_mover", fs, "propose"), { path: "letter.txt" });
  assert.equal(proposal.kind, "quarantine");
  assert.equal(readFileSync(join(dataDir, "docs", "letter.txt"), "utf8"), "test");
});

test("web tool passes its normalized scope to the guarded fetch", async (t) => {
  const { registry, tool, web } = fixture(t);
  const result = await registry.run(tool("web_fetch", { allowedDomains: ["EXAMPLE.COM."] }), { url: "https://example.com/" });
  assert.equal(result.source, "web");
  assert.deepEqual(web, [{ url: "https://example.com/", allowed: ["example.com"] }]);
});

test("file writer proposes UTF-8 text only within an existing direct writable folder", async (t) => {
  const { registry, fs, tool, dataDir } = fixture(t);
  const writer = tool("file_writer", fs, "propose");
  const docs = join(dataDir, "docs");
  mkdirSync(join(docs, "reports"));
  symlinkSync(join(docs, "reports"), join(docs, "alias"));
  symlinkSync(join(dataDir, "missing"), join(docs, "dangling.txt"));
  const content = "name,amount\nCafé,20\n";
  const { proposal } = await registry.run(writer, { path: "reports/new.csv", content });
  assert.equal(proposal.kind, "file_write");
  assert.equal(proposal.content, content);
  assert.equal(proposal.path, "reports/new.csv");
  assert.equal(existsSync(join(docs, proposal.path)), false);
  assert.throws(() => registry.instance({ ...writer, scope: { ...fs, mountId: "readonly" } }), { code: "path_denied" });
  assert.throws(() => registry.instance({ ...writer, permission: "write" }), { code: "permission_denied" });
  assert.throws(() => registry.instance({ ...writer, scope: { ...fs, folder: "docs/alias" } }), { code: "path_denied" });
  assert.throws(() => assertToolMix([tool("weather"), writer]), { code: "invalid_tool" });
  for (const path of ["../outside", "/tmp/absolute", "missing/new.txt", "alias/new.txt", ".lab-agents-write-temp"]) {
    await assert.rejects(registry.run(writer, { path, content }), { code: "path_denied" });
  }
  for (const path of ["letter.txt", "reports", "dangling.txt"]) {
    await assert.rejects(registry.run(writer, { path, content }), { code: "file_conflict" });
  }
  for (const content of ["\0", "é".repeat(8200)]) {
    await assert.rejects(registry.run(writer, { path: "large.txt", content }), { code: "invalid_tool" });
  }
});

test("duplicate candidate scan streams progress and obeys abort", async (t) => {
  const { registry, fs, tool } = fixture(t);
  const instance = tool("dup_finder", fs);
  const events = [];
  const found = await registry.run(instance, {}, { emit: (event) => events.push(event) });
  assert.equal(found.scanned, 2);
  assert.equal(found.groups[0].count, 2);
  assert.deepEqual(events, [{ scanned: 2 }]);
  const kill = new AbortController();
  await assert.rejects(registry.run(instance, {}, { emit: () => kill.abort(new Error("killed")) }, kill.signal), /killed/);
  const cases = [tool("datetime"), tool("disk_status"), tool("file_reader", fs), tool("web_fetch"),
    instance, tool("file_mover", fs, "propose")];
  for (const config of cases) {
    await assert.rejects(registry.run(config, {}, {}, kill.signal), /killed/);
  }
});

test("portfolio reports exact market dates and computes fractional positions across lots", async (t) => {
  const { registry, dataDir, fs, tool } = fixture(t);
  writeFileSync(join(dataDir, "docs", "closes.csv"), [
    '"symbol","date","close_usd"', 'NVDA,2026-11-23,80', 'NVDA,2026-11-24,100.555', 'OTHER,2026-11-25,20',
  ].join("\r\n"));
  writeFileSync(join(dataDir, "docs", "holdings.csv"), [
    "symbol,as_of,shares,cost_basis_usd", "NVDA,2026-11-23,10,900", "NVDA,2026-11-24,1.5,160", "NVDA,2026-11-24,0.75,90",
  ].join("\n"));
  const instance = tool("portfolio_close", fs);
  const current = await registry.run(instance, { symbol: "nvda" });
  assert.equal(current.tradingDate, "2026-11-24");
  assert.equal(current.closeUsd, "100.555");
  assert.equal(current.shares, "2.25");
  assert.equal(current.costBasisUsd, "250.00");
  assert.equal(current.marketValueUsd, "226.25");
  assert.equal(current.unrealizedProfitLossUsd, "-23.75");
  assert.deepEqual(await registry.run(instance, { symbol: "NVDA", date: "2026-11-25" }), {
    symbol: "NVDA", requestedDate: "2026-11-25", latestAvailableDate: "2026-11-24", status: "close_missing",
  });
  assert.equal((await registry.run(instance, { symbol: "OTHER" })).status, "holdings_missing");
  await assert.rejects(registry.run(instance, { symbol: "NVDA", date: "2026-02-30" }), { code: "portfolio_data" });
});

test("describeActionTools lists only action tools with their mount or managed table target", (t) => {
  const { dataDir, tool } = fixture(t);
  const database = openDatabase(join(dataDir, "actions.sqlite"));
  t.after(() => database.close());
  database.exec("INSERT INTO users(id,dsm_username,role,created_at) VALUES(1,'one','user','now')");
  const proposal = proposeCreateTable(database, { name: "securities_tx", columns: [{ name: "asset", type: "TEXT" }] });
  const created = applySqliteTableProposal(database, 1, proposal, () => new Date());
  const actions = describeActionTools([
    tool("datetime"),
    tool("sqlite_reader", { tableId: created.tableId }),
    tool("file_writer", { mountId: "data", folder: "docs" }, "propose"),
    tool("sqlite_table_creator", {}, "propose"),
    tool("sqlite_log", { tableId: created.tableId }, "propose"),
    tool("sqlite_table_dropper", { tableId: 999 }, "propose"),
    tool("personality_proposal", {}, "propose"),
  ], { database, ownerId: 1 });
  assert.deepEqual(actions, [
    "File Writer(data/docs)",
    "SQLite Table Creator",
    "SQLite Log(securities_tx)",
    "SQLite Table Dropper(unavailable)",
    "Personality Proposal",
  ]);
});
