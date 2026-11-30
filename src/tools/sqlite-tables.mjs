import { createHash } from "node:crypto";
import { SafetyError } from "../errors.mjs";

const name = { type: "string", minLength: 1, maxLength: 48 };
const flag = { type: "boolean" };
const dataTypes = ["TEXT", "INTEGER", "REAL"];
const reservedNames = new Set(["rowid", "oid", "ledger_transactions"]);
export const rowIdentifier = "__row_id";
export const tableId = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
export const tableName = { ...name, description: "A SQL table name, such as securities. Use letters, digits, or underscores." };
export const tableColumns = {
  type: "array", minItems: 1, maxItems: 24,
  items: { type: "object", additionalProperties: false, required: ["name", "type"],
    properties: { name, type: { type: "string", enum: dataTypes }, required: flag, unique: flag } },
};
export const uniqueColumns = {
  type: "array", minItems: 1, maxItems: 8,
  items: { type: "array", minItems: 2, maxItems: 8, items: name },
  description: "Optional groups of columns that must be unique together.",
};
export const sqliteApprovalTools = new Map([
  ["sqlite_create_table", "sqlite_table_creator"],
  ["sqlite_drop_table", "sqlite_table_dropper"],
  ["sqlite_change_row", "sqlite_log"],
]);

function invalid(message) {
  throw new SafetyError("invalid_tool", message);
}

function conflict(message) {
  throw new SafetyError("sqlite_conflict", message);
}

function sqlName(value) {
  const normalized = value.toLowerCase();
  if (!/^[a-z][a-z0-9_]{0,47}$/.test(normalized) ||
      normalized.startsWith("sqlite_") || normalized.startsWith("lab_agents_") || reservedNames.has(normalized)) {
    invalid("Use an available name starting with a letter and containing only letters, digits or underscores");
  }
  return normalized;
}

export function quoteIdentifier(value) {
  return '"' + value.replaceAll('"', '""') + '"';
}

export function tableSource(name) {
  return "main." + quoteIdentifier(name);
}

function normalizeSchema({ name, columns, unique = [] }) {
  const normalized = columns.map((column) => ({
    name: sqlName(column.name), type: column.type, required: column.required ?? false, unique: column.unique ?? false,
  }));
  const names = new Set(normalized.map((column) => column.name));
  if (names.size !== normalized.length) invalid("Use distinct column names");
  const groups = unique.map((group) => {
    const order = group.map(sqlName);
    if (new Set(order).size !== order.length || order.some((column) => !names.has(column))) {
      invalid("Unique constraints must use distinct columns from the proposal");
    }
    return order;
  });
  return { name: sqlName(name), columns: normalized, unique: groups };
}

function createSql(schema) {
  const definitions = [
    quoteIdentifier(rowIdentifier) + " INTEGER PRIMARY KEY AUTOINCREMENT",
    ...schema.columns.map(({ name, type, required, unique }) =>
      [quoteIdentifier(name), type, required && "NOT NULL", unique && "UNIQUE"].filter(Boolean).join(" ")),
    ...schema.unique.map((group) => "UNIQUE (" + group.map(quoteIdentifier).join(", ") + ")"),
  ];
  return "CREATE TABLE " + quoteIdentifier(schema.name) + " (\n  " + definitions.join(",\n  ") + "\n) STRICT";
}

function assertFree(database, name) {
  const taken = database.prepare("SELECT 1 FROM main.sqlite_schema WHERE name=? COLLATE NOCASE").get(name);
  const registered = database.prepare("SELECT 1 FROM agent_sqlite_tables WHERE name=?").get(name);
  if (taken || registered) conflict("That SQLite table name is already in use");
}

export function listSqliteTables(database, ownerId) {
  return database.prepare("SELECT id,name FROM agent_sqlite_tables WHERE owner_id=? ORDER BY name").all(ownerId);
}

export function getSqliteTable(database, ownerId, id) {
  const row = database.prepare("SELECT id,name,schema_json FROM agent_sqlite_tables WHERE owner_id=? AND id=?").get(ownerId, id);
  if (!row) throw new SafetyError("not_found", "The selected SQLite table is unavailable");
  const { schema_json, ...table } = row;
  const schema = JSON.parse(schema_json);
  const stored = database.prepare("SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?").get(table.name);
  const trigger = database.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='trigger' AND tbl_name=? COLLATE NOCASE").get(table.name);
  if (stored?.sql !== createSql(schema) || trigger) conflict("The managed SQLite table schema has changed");
  return { ...table, schema };
}

function snapshot(database, table) {
  const hash = createHash("sha256");
  const query = database.prepare("SELECT * FROM " + tableSource(table.name) + " ORDER BY " + quoteIdentifier(rowIdentifier));
  query.setReadBigInts(true);
  let rowCount = 0;
  for (const row of query.iterate()) {
    hash.update(JSON.stringify(row, (_key, value) => typeof value === "bigint" ? value.toString() : value));
    rowCount++;
  }
  return { rowCount, digest: hash.digest("hex") };
}

export function proposeCreateTable(database, args) {
  const schema = normalizeSchema(args);
  assertFree(database, schema.name);
  return { kind: "sqlite_create_table", schema, sql: createSql(schema) };
}

export function proposeDropTable(database, ownerId, id) {
  const table = getSqliteTable(database, ownerId, id);
  return { kind: "sqlite_drop_table", tableId: id, tableName: table.name, ...snapshot(database, table) };
}

export function applySqliteTableProposal(database, ownerId, proposal, now) {
  if (proposal.kind === "sqlite_create_table") {
    const schema = proposal.schema;
    assertFree(database, schema.name);
    database.exec(createSql(schema));
    const result = database.prepare(`
      INSERT INTO agent_sqlite_tables (owner_id,name,schema_json,created_at) VALUES (?,?,?,?) RETURNING id
    `).get(ownerId, schema.name, JSON.stringify(schema), now().toISOString());
    return { tableId: result.id, tableName: schema.name };
  }

  const table = getSqliteTable(database, ownerId, proposal.tableId);
  if (snapshot(database, table).digest !== proposal.digest) conflict("Table rows changed. Reject this request and ask for a fresh proposal");
  const referenced = database.prepare(`
    SELECT 1 FROM main.sqlite_schema AS source, pragma_foreign_key_list(source.name, 'main') AS fk
    WHERE source.type='table' AND fk."table"=? COLLATE NOCASE
    LIMIT 1
  `).get(table.name);
  if (referenced) conflict("Another SQLite table references this table");
  database.exec("DROP TABLE " + tableSource(table.name));
  database.prepare("DELETE FROM agent_sqlite_tables WHERE owner_id=? AND id=?").run(ownerId, table.id);
  return { tableId: table.id, tableName: table.name, droppedRows: proposal.rowCount };
}
