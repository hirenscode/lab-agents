import { SafetyError } from "../errors.mjs";
import { getSqliteTable, quoteIdentifier, rowIdentifier, tableId, tableSource } from "./sqlite-tables.mjs";

const rowKey = quoteIdentifier(rowIdentifier);
const signedInteger = /^-?(?:0|[1-9]\d{0,18})$/;
const maxInteger = (1n << 63n) - 1n;
const maxCellLength = 1000;
const columnName = { type: "string", minLength: 1, maxLength: 48 };
const value = { anyOf: [{ type: "string", maxLength: maxCellLength }, { type: "number" }, { type: "null" }] };
const comparison = { eq: "=", ne: "<>", lt: "<", le: "<=", gt: ">", ge: ">=" };
const items = (properties) => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });
export const selectFields = {
  columns: { type: "array", minItems: 1, maxItems: 24, items: columnName, description: "Columns to return. Defaults to all columns." },
  filters: { type: "array", minItems: 1, maxItems: 8, items: items({
    column: columnName, operator: { type: "string", enum: Object.keys(comparison) }, value,
  }) },
  orderBy: columnName,
  direction: { type: "string", enum: ["asc", "desc"] },
  limit: { type: "integer", minimum: 1, maximum: 25 },
  offset: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
};
export const logFields = {
  operation: { type: "string", enum: ["select", "insert", "update", "delete"] },
  ...selectFields,
  rowId: { ...tableId, description: "Use __row_id from a read for an update or delete." },
  values: { type: "array", minItems: 1, maxItems: 24, items: items({ column: columnName, value }),
    description: "Values to insert or change. Use strings for integers beyond the JavaScript safe range." },
};
const mutationFields = { insert: ["values"], update: ["rowId", "values"], delete: ["rowId"] };

function invalid(message) {
  throw new SafetyError("invalid_tool", message);
}

function conflict(message) {
  throw new SafetyError("sqlite_conflict", message);
}

function exposed(value) {
  if (typeof value !== "bigint") return value;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : value.toString();
}

function exposedRow(row) {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, exposed(value)]));
}

function cell(column, value, filter = false) {
  if (value === null && (filter || !column.required)) return value;
  if (column.type === "TEXT" && typeof value === "string" && value.length <= maxCellLength &&
      value.isWellFormed() && !value.includes("\0")) return value;
  if (column.type === "REAL" && Number.isFinite(value)) return value;
  if (column.type === "INTEGER" && (Number.isSafeInteger(value) || typeof value === "string" && signedInteger.test(value))) {
    const number = BigInt(value);
    if (number >= -maxInteger - 1n && number <= maxInteger) return number;
  }
  invalid(`Enter a valid ${column.type} value for ${column.name}`);
}

function schemaColumn(table, value, allowRowId = false) {
  if (allowRowId && value === rowIdentifier) return { name: rowIdentifier, type: "INTEGER", required: true };
  const column = table.schema.columns.find(({ name }) => name === value.toLowerCase());
  if (!column) invalid("Choose a column in the selected SQLite table");
  return column;
}

function readRow(database, table, id) {
  const query = database.prepare("SELECT * FROM " + tableSource(table.name) + " WHERE " + rowKey + "=?");
  query.setReadBigInts(true);
  const row = query.get(id);
  if (row) return exposedRow(row);
}

export function selectSqliteRows(database, ownerId, tableId, args) {
  const table = getSqliteTable(database, ownerId, tableId);
  const { columns, filters = [], orderBy = rowIdentifier, direction = "asc", limit = 8, offset = 0 } = args;
  const selected = columns?.map((item) => schemaColumn(table, item, true)) ?? table.schema.columns;
  const projections = [...new Set([rowIdentifier, ...selected.map(({ name }) => name)])];
  const terms = [];
  const bindings = [];
  for (const { column: name, operator, value } of filters) {
    const column = schemaColumn(table, name, true);
    const bound = cell(column, value, true);
    let op = comparison[operator];
    if (bound === null) {
      if (!["eq", "ne"].includes(operator)) invalid("Compare null using eq or ne");
      op = operator === "eq" ? "IS" : "IS NOT";
    }
    terms.push(quoteIdentifier(column.name) + " " + op + " ?");
    bindings.push(bound);
  }
  const where = terms.length ? " WHERE " + terms.join(" AND ") : "";
  const sort = schemaColumn(table, orderBy, true);
  const order = quoteIdentifier(sort.name) + (direction === "desc" ? " DESC" : " ASC") +
    (sort.name === rowIdentifier ? "" : ", " + rowKey);
  const query = database.prepare("SELECT " + projections.map(quoteIdentifier).join(", ") + " FROM " +
    tableSource(table.name) + where + " ORDER BY " + order + " LIMIT ? OFFSET ?");
  query.setReadBigInts(true);
  const rows = [];
  const result = { tableName: table.name, columns: table.schema.columns, rows };
  for (const row of query.iterate(...bindings, limit + 1, offset)) {
    const visible = exposedRow(row);
    if (rows.length === limit || JSON.stringify({ ...result, rows: [...rows, visible] }).length > 3800) {
      if (!rows.length) invalid("This row is too wide for one tool result. Choose fewer columns");
      result.nextOffset = offset + rows.length;
      break;
    }
    rows.push(visible);
  }
  return result;
}

export function runSqliteLog(database, ownerId, id, { operation, ...args }) {
  const expected = operation === "select" ? Object.keys(selectFields) : mutationFields[operation];
  if (Object.keys(args).some((key) => !expected.includes(key)) ||
      operation !== "select" && expected.some((key) => !Object.hasOwn(args, key))) {
    invalid("Supply only the fields required by the selected SQLite operation");
  }
  if (operation === "select") return selectSqliteRows(database, ownerId, id, args);

  const table = getSqliteTable(database, ownerId, id);
  const previous = args.rowId === undefined ? null : readRow(database, table, args.rowId);
  if (args.rowId !== undefined && !previous) invalid("Choose an existing __row_id in this table");
  const values = new Map();
  for (const { column: name, value } of args.values ?? []) {
    const column = schemaColumn(table, name);
    if (values.has(column.name)) invalid("Provide each column once");
    values.set(column.name, exposed(cell(column, value)));
  }
  if (operation === "insert") {
    for (const column of table.schema.columns) {
      if (values.has(column.name)) continue;
      if (column.required) invalid(`Supply a value for ${column.name}`);
      values.set(column.name, null);
    }
  }
  return { proposal: { kind: "sqlite_change_row", operation, tableId: id, tableName: table.name, rowId: args.rowId,
    previous, values: Object.fromEntries(values) } };
}

export function applySqliteRowProposal(database, ownerId, proposal) {
  const { operation, tableId, rowId, previous, values } = proposal;
  const table = getSqliteTable(database, ownerId, tableId);
  const reference = tableSource(table.name);
  if (operation !== "insert" && JSON.stringify(readRow(database, table, rowId)) !== JSON.stringify(previous)) {
    conflict("The row changed. Reject this request and ask for a fresh proposal");
  }
  const names = Object.keys(values);
  const bindings = names.map((name) => cell(schemaColumn(table, name), values[name]));
  let changedId = rowId;
  try {
    if (operation === "insert") {
      const query = "INSERT INTO " + reference + " (" + names.map(quoteIdentifier).join(", ") + ") VALUES (" +
        names.map(() => "?").join(", ") + ") RETURNING " + rowKey;
      changedId = database.prepare(query).get(...bindings)[rowIdentifier];
    } else if (operation === "update") {
      const query = "UPDATE " + reference + " SET " + names.map((name) => quoteIdentifier(name) + "=?").join(", ") +
        " WHERE " + rowKey + "=?";
      database.prepare(query).run(...bindings, rowId);
    } else {
      database.prepare("DELETE FROM " + reference + " WHERE " + rowKey + "=?").run(rowId);
    }
  } catch (error) {
    if ((error.errcode & 0xff) !== 19) throw error;
    conflict("The change conflicts with a table constraint. Reject this request and ask for a fresh proposal");
  }
  return { tableId, tableName: table.name, operation, rowId: changedId };
}
