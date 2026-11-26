import { SafetyError } from "../errors.mjs";
import { openScopedFile } from "./files.mjs";

const csvLimit = 256 * 1024;
const scale = 1_000_000n;
const symbolPattern = /^[A-Z][A-Z0-9.-]{0,14}$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;

function invalid(message) {
  throw new SafetyError("portfolio_data", message);
}

function date(value) {
  if (!dayPattern.test(value)) return false;
  const day = new Date(value);
  return Number.isFinite(day.valueOf()) && day.toISOString().startsWith(value);
}

function decimal(value) {
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(value)) invalid("Use nonnegative decimal numbers in the portfolio exports");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * scale + BigInt(fraction.padEnd(6, "0"));
}

function fixed(value, minimumFraction = 0) {
  const fraction = String(value % scale).padStart(6, "0").replace(/0+$/, "").padEnd(minimumFraction, "0");
  return String(value / scale) + (fraction ? "." + fraction : "");
}

function usd(value) {
  const cent = scale * scale / 100n;
  const cents = ((value < 0n ? -value : value) + cent / 2n) / cent;
  return (value < 0n && cents > 0n ? "-" : "") + String(cents / 100n) + "." + String(cents % 100n).padStart(2, "0");
}

function cells(line) {
  // The export schema contains only symbols, dates and numbers.
  return line.split(",").map((value) => value.trim().replace(/^"([^"]*)"$/, "$1"));
}

async function rows(pathGuard, scope, name, columns, signal) {
  let file;
  try {
    file = await openScopedFile(pathGuard, scope, name, signal);
  } catch (error) {
    if ((error.cause?.code ?? error.code) === "ENOENT") return null;
    throw error;
  }
  let content;
  try {
    const buffer = Buffer.alloc(csvLimit + 1);
    let length = 0;
    while (length < buffer.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > csvLimit) invalid(name + " exceeds the 256 KiB import limit");
    content = buffer.toString("utf8", 0, length).replace(/^\uFEFF/, "");
  } finally { await file.close(); }
  const [first, ...lines] = content.split(/\r?\n/).filter((line) => line.trim());
  const header = cells(first ?? "").map((name) => name.toLowerCase());
  const indices = columns.map((column) => header.indexOf(column));
  if (indices.some((index) => index < 0) || new Set(header).size !== header.length) {
    invalid(name + " requires headers " + columns.join(", "));
  }
  return lines.map((line) => {
    const row = cells(line);
    if (row.length !== header.length) invalid(name + " has a malformed row");
    return indices.map((index) => row[index]);
  });
}

export async function portfolioAtClose({ symbol, date: requested }, pathGuard, scope, signal) {
  const ticker = symbol.trim().toUpperCase();
  if (!symbolPattern.test(ticker)) invalid("Enter a supported stock symbol");
  if (requested !== undefined && !date(requested)) invalid("Enter a valid market date as YYYY-MM-DD");

  const closes = await rows(pathGuard, scope, "closes.csv", ["symbol", "date", "close_usd"], signal);
  const matching = new Map();
  for (const [name, day, price] of closes ?? []) {
    if (ticker !== name.toUpperCase()) continue;
    if (!date(day) || matching.has(day)) invalid("The stock has an invalid or duplicate close date");
    matching.set(day, decimal(price));
  }
  const latestAvailableDate = [...matching.keys()].sort().at(-1) ?? null;
  const tradingDate = requested ?? latestAvailableDate;
  const close = matching.get(tradingDate);
  if (close === undefined) return { symbol: ticker, requestedDate: tradingDate, latestAvailableDate, status: "close_missing" };
  const quote = { symbol: ticker, tradingDate, currency: "USD", closeUsd: fixed(close, 2), source: "Local closing-price and holdings exports" };

  const positions = await rows(pathGuard, scope, "holdings.csv", ["symbol", "as_of", "shares", "cost_basis_usd"], signal);
  let shares = 0n;
  let basis = 0n;
  for (const [name, day, quantity, cost] of positions ?? []) {
    if (ticker !== name.toUpperCase() || day !== tradingDate) continue;
    shares += decimal(quantity);
    basis += decimal(cost);
  }
  if (shares === 0n) return { ...quote, latestAvailableDate, status: "holdings_missing" };
  const marketValue = close * shares;
  const costBasis = basis * scale;
  return {
    ...quote, status: "ok", shares: fixed(shares),
    costBasisUsd: usd(costBasis), marketValueUsd: usd(marketValue), unrealizedProfitLossUsd: usd(marketValue - costBasis),
  };
}
