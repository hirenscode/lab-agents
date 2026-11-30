import { recordAudit } from "../db/audit.mjs";
import { SafetyError } from "../errors.mjs";

export const ledgerName = { type: "string", minLength: 1, maxLength: 48 };
const date = { type: "string", minLength: 10, maxLength: 10 };
const amountLimit = 9_999_999_999_999;

export const transactionFields = {
  occurredOn: { ...date, description: "Transaction date in YYYY-MM-DD format." },
  amountMinor: { type: "integer", minimum: -amountLimit, maximum: amountLimit,
    description: "Signed amount in the currency's smallest unit. Negative for spending, positive for money received. For example, -2450 is a USD 24.50 expense." },
  currency: { type: "string", minLength: 3, maxLength: 3, description: "Three-letter currency code, such as USD." },
  description: { type: "string", minLength: 1, maxLength: 180, description: "Short description of the transaction." },
  category: { type: "string", minLength: 1, maxLength: 48, description: "Optional category, such as groceries." },
  reference: { type: "string", minLength: 1, maxLength: 64, description: "Optional receipt or statement reference. Leave out account and card numbers." },
};

export const transactionFilters = {
  from: { ...date, description: "Inclusive earliest transaction date in YYYY-MM-DD format." },
  through: { ...date, description: "Inclusive latest transaction date in YYYY-MM-DD format." },
  beforeId: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER,
    description: "Use the previous result's nextBeforeId to fetch an older page." },
  limit: { type: "integer", minimum: 1, maximum: 12, description: "Maximum number of entries. Defaults to 8." },
};

function invalid(message) {
  throw new SafetyError("invalid_tool", message);
}

export function normalizeLedgerName(value) {
  const name = value.trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) invalid("Use letters, numbers, or single hyphens in the ledger name");
  return name;
}

export function validateDate(value) {
  const time = Date.parse(value + "T00:00:00.000Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    invalid("Use a valid transaction date in YYYY-MM-DD format");
  }
}

function field(value, label) {
  if (/[\p{Cc}]/u.test(value) || !value.isWellFormed() || !value.trim()) invalid(`Enter a valid transaction ${label}`);
  return value.trim();
}

export function proposeTransaction(ledger, args) {
  const { occurredOn, amountMinor, description, category, reference } = args;
  validateDate(occurredOn);
  if (amountMinor === 0) invalid("Enter a nonzero transaction amount");
  if (!/^[a-z]{3}$/i.test(args.currency)) invalid("Use a three-letter currency code");
  return {
    kind: "ledger_transaction", ledger,
    transaction: { occurredOn, amountMinor, currency: args.currency.toUpperCase(), description: field(description, "description"),
      ...(category !== undefined && { category: field(category, "category") }),
      ...(reference !== undefined && { reference: field(reference, "reference") }) },
  };
}

export function recordTransaction(database, { approvalId, userId, agentId, runId, proposal }, now) {
  const { ledger, transaction: { occurredOn, amountMinor, currency, description, category = "", reference = "" } } = proposal;
  database.exec("BEGIN IMMEDIATE");
  try {
    const saved = database.prepare(`
      INSERT INTO ledger_transactions (owner_id,agent_id,approval_id,ledger,occurred_on,amount_minor,currency,
        description,category,reference,recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(approval_id) DO NOTHING
      RETURNING id
    `).get(userId, agentId, approvalId, ledger, occurredOn, amountMinor, currency, description, category, reference, now().toISOString());
    if (saved) recordAudit(database, { action: "ledger_transaction", userId, runId, approvalId }, now);
    const { id } = saved ?? database.prepare(`
      SELECT id FROM ledger_transactions WHERE approval_id=? AND owner_id=? AND agent_id=? AND ledger=?
    `).get(approvalId, userId, agentId, ledger);
    database.exec("COMMIT");
    return { id, ledger };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function readTransactions(database, userId, ledger, { from, through, beforeId, limit = 8 }) {
  if (from !== undefined) validateDate(from);
  if (through !== undefined) validateDate(through);
  if (from && through && from > through) invalid("The start date must be on or before the end date");
  const rows = database.prepare(`
    SELECT id,occurred_on AS occurredOn,amount_minor AS amountMinor,currency,description,
      nullif(category,'') AS category,nullif(reference,'') AS reference
    FROM ledger_transactions
    WHERE owner_id=? AND ledger=? AND id < ?
      AND occurred_on BETWEEN ? AND ?
    ORDER BY id DESC LIMIT ?
  `).all(userId, ledger, beforeId ?? Number.MAX_SAFE_INTEGER, from ?? "0000-01-01", through ?? "9999-12-31", limit + 1);
  const transactions = [];
  for (const row of rows) {
    if (transactions.length === limit || JSON.stringify([...transactions, row]).length > 3700) break;
    transactions.push(row);
  }
  return { ledger, transactions, ...(transactions.length < rows.length && { nextBeforeId: transactions.at(-1).id }) };
}
