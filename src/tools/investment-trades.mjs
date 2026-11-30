import { recordAudit } from "../db/audit.mjs";
import { SafetyError } from "../errors.mjs";
import { transactionFilters, validateDate } from "./transaction-ledger.mjs";

const scale = 100_000_000n;
const maxScaledValue = (1n << 63n) - 1n;
const text = (maxLength, description) => ({ type: "string", minLength: 1, maxLength, description });
const decimal = (description) => text(20, description);
const assetClass = { ...text(9, "Instrument class."), enum: ["crypto", "stock", "commodity"] };
const instrument = text(24, "Instrument symbol such as BTC, NVDA, or XAU.");
const currency = text(12, "Quote currency or asset code such as USD, EUR, or USDC.");
const tradeId = text(64, "Source trade ID exactly as reported. Omit when unavailable.");

export const tradeFields = {
  tradedAt: text(19, "Source timestamp in YYYY-MM-DD HH:MM:SS. Keep the reported time."),
  tradeId,
  platform: text(64, "Platform or broker exactly as reported."),
  assetClass,
  instrument,
  currency,
  side: { ...text(4, "Trade side."), enum: ["BUY", "SELL"] },
  quantity: decimal("Trade size as a positive decimal string, up to eight fractional digits."),
  unitPrice: decimal("Price per unit in the quote currency as a positive decimal string."),
  fee: decimal("Nonnegative fee as a decimal string. Use zero only if the source shows zero."),
  feeCurrency: text(12, "Currency or asset of the fee. Defaults to the quote currency."),
  totalAmount: decimal("Nonnegative total in the quote currency as reported, as a decimal string."),
};

export const requiredTradeFields = [
  "tradedAt", "platform", "assetClass", "instrument", "currency", "side", "quantity", "unitPrice", "fee", "totalAmount",
];

export const tradeFilters = { ...transactionFilters,
  beforeId: { ...transactionFilters.beforeId, description: "Use nextBeforeId from the previous page." },
  assetClass, instrument, currency, tradeId,
};

function invalid(message) {
  throw new SafetyError("invalid_tool", message);
}

function clean(value, label) {
  if (/[\p{Cc}]/u.test(value) || !value.isWellFormed() || !value.trim()) invalid(`Enter a valid ${label}`);
  return value.trim();
}

function code(value, label, pattern) {
  const normalized = value.trim().toUpperCase();
  if (!pattern.test(normalized)) invalid(`Enter a valid ${label} code`);
  return normalized;
}

function instrumentCode(value) {
  return code(value, "instrument", /^[A-Z0-9][A-Z0-9._:/=-]{0,23}$/);
}

function currencyCode(value) {
  return code(value, "currency", /^[A-Z][A-Z0-9]{2,11}$/);
}

function scaled(value, label, positive = false) {
  if (!/^\d{1,11}(?:\.\d{1,8})?$/.test(value)) invalid(`Enter ${label} as a decimal string with up to eight fractional digits`);
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole) * scale + BigInt(fraction.padEnd(8, "0"));
  if (amount > maxScaledValue || (positive && amount === 0n)) invalid(`Enter a supported ${label}`);
  return amount;
}

function decimalString(value) {
  const fraction = (value % scale).toString().padStart(8, "0").replace(/0+$/, "");
  return (value / scale).toString() + (fraction ? "." + fraction : "");
}

function tradeAmounts(trade) {
  return [scaled(trade.quantity, "trade size", true), scaled(trade.unitPrice, "unit price", true),
    scaled(trade.fee, "fee"), scaled(trade.totalAmount, "total amount")];
}

function sourceTrade(database, userId, ledger, trade) {
  if (trade.tradeId == null) return;
  return database.prepare(`
    SELECT id FROM investment_trades
    WHERE owner_id=? AND ledger=? AND platform=? AND instrument=? AND currency=? AND trade_id=?
  `).get(userId, ledger, trade.platform, trade.instrument, trade.currency, trade.tradeId);
}

export function proposeTrade(database, userId, ledger, args) {
  if (!/^\d{4}-\d{2}-\d{2} (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(args.tradedAt)) {
    invalid("Enter a trade timestamp in YYYY-MM-DD HH:MM:SS format");
  }
  validateDate(args.tradedAt.slice(0, 10));
  const [quantity, unitPrice, fee, totalAmount] = tradeAmounts(args).map(decimalString);
  const currency = currencyCode(args.currency);
  const trade = {
    tradedAt: args.tradedAt, tradeId: args.tradeId === undefined ? null : clean(args.tradeId, "trade ID"),
    platform: clean(args.platform, "platform"), assetClass: args.assetClass,
    instrument: instrumentCode(args.instrument), currency, side: args.side,
    quantity, unitPrice, fee, feeCurrency: args.feeCurrency === undefined ? currency : currencyCode(args.feeCurrency),
    totalAmount,
  };
  const existing = sourceTrade(database, userId, ledger, trade);
  if (existing) return { duplicate: true, tradeId: trade.tradeId, existingId: existing.id, ledger };
  return { proposal: { kind: "investment_trade", ledger, trade } };
}

export function recordTrade(database, { approvalId, userId, agentId, runId, proposal }, now) {
  const { ledger, trade } = proposal;
  const [quantity, unitPrice, fee, totalAmount] = tradeAmounts(trade);
  database.exec("BEGIN IMMEDIATE");
  try {
    const saved = database.prepare(`
      INSERT INTO investment_trades (owner_id,agent_id,approval_id,ledger,traded_at,trade_id,platform,asset_class,
        instrument,currency,side,quantity_scaled,unit_price_scaled,fee_scaled,fee_currency,total_amount_scaled,recorded_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT DO NOTHING RETURNING id
    `).get(userId, agentId, approvalId, ledger, trade.tradedAt, trade.tradeId, trade.platform, trade.assetClass,
      trade.instrument, trade.currency, trade.side, quantity, unitPrice, fee, trade.feeCurrency, totalAmount, now().toISOString());

    if (saved) recordAudit(database, { action: "investment_trade", userId, runId, approvalId }, now);
    const recorded = saved ?? database.prepare(`
      SELECT id FROM investment_trades WHERE approval_id=? AND owner_id=? AND agent_id=? AND ledger=?
    `).get(approvalId, userId, agentId, ledger);
    const existing = recorded ?? sourceTrade(database, userId, ledger, trade);
    if (!existing) invalid("The trade conflicts with an existing approval");
    const result = { id: existing.id, ledger, ...(!recorded && { duplicate: true }) };
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function readTrades(database, userId, ledger, filters) {
  const { from, through, beforeId, limit = 8, assetClass, instrument, currency, tradeId } = filters;
  if (from !== undefined) validateDate(from);
  if (through !== undefined) validateDate(through);
  if (from && through && from > through) invalid("The start date must be on or before the end date");
  const cursor = beforeId === undefined ? undefined : database.prepare(`
    SELECT id,traded_at FROM investment_trades WHERE owner_id=? AND ledger=? AND id=?
  `).get(userId, ledger, beforeId);
  if (beforeId !== undefined && !cursor) invalid("Use a cursor from this investment ledger");

  const select = database.prepare(`
    SELECT id,traded_at AS tradedAt,trade_id AS tradeId,platform,asset_class AS assetClass,instrument,currency,side,
      quantity,unit_price AS unitPrice,fee,fee_currency AS feeCurrency,total_amount AS totalAmount
    FROM investment_trade_details WHERE owner_id=? AND ledger=? AND traded_at BETWEEN ? AND ?
      AND (traded_at,id) < (?,?)
      AND asset_class=coalesce(?,asset_class) AND instrument=coalesce(?,instrument) AND currency=coalesce(?,currency)
      AND (? IS NULL OR trade_id=?)
    ORDER BY traded_at DESC,id DESC LIMIT ?
  `);
  const sourceId = tradeId === undefined ? null : clean(tradeId, "trade ID");
  const rows = select.all(userId, ledger, (from ?? "0000-01-01") + " 00:00:00", (through ?? "9999-12-31") + " 23:59:59",
    cursor?.traded_at ?? "9999-12-31 23:59:59~", cursor?.id ?? Number.MAX_SAFE_INTEGER, assetClass ?? null,
    instrument === undefined ? null : instrumentCode(instrument), currency === undefined ? null : currencyCode(currency),
    sourceId, sourceId, limit + 1);
  const trades = [];
  for (const trade of rows) {
    if (trades.length === limit || JSON.stringify([...trades, trade]).length > 3700) break;
    trades.push(trade);
  }
  return { ledger, trades, ...(trades.length < rows.length && { nextBeforeId: trades.at(-1).id }) };
}
