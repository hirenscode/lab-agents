CREATE TABLE investment_trades (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  agent_id INTEGER NOT NULL,
  approval_id INTEGER NOT NULL UNIQUE REFERENCES approvals(id),
  ledger TEXT NOT NULL,
  traded_at TEXT NOT NULL,
  trade_id TEXT,
  platform TEXT NOT NULL COLLATE NOCASE,
  asset_class TEXT NOT NULL CHECK (asset_class IN ('crypto', 'stock', 'commodity')),
  instrument TEXT NOT NULL,
  currency TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  quantity_scaled INTEGER NOT NULL CHECK (quantity_scaled > 0),
  unit_price_scaled INTEGER NOT NULL CHECK (unit_price_scaled > 0),
  fee_scaled INTEGER NOT NULL CHECK (fee_scaled >= 0),
  fee_currency TEXT NOT NULL,
  total_amount_scaled INTEGER NOT NULL CHECK (total_amount_scaled >= 0),
  recorded_at TEXT NOT NULL,
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id),
  UNIQUE (owner_id, ledger, platform, instrument, currency, trade_id)
) STRICT;

CREATE INDEX investment_trades_owner_ledger_date
  ON investment_trades (owner_id, ledger, traded_at DESC, id DESC);

-- Format the scaled integers as exact decimals for human queries and exports.
CREATE VIEW investment_trade_details AS
SELECT id, owner_id, agent_id, approval_id, ledger, traded_at, trade_id, platform,
  asset_class, instrument, currency, side,
  rtrim(rtrim(printf('%lld.%08lld', quantity_scaled / 100000000, quantity_scaled % 100000000), '0'), '.') AS quantity,
  rtrim(rtrim(printf('%lld.%08lld', unit_price_scaled / 100000000, unit_price_scaled % 100000000), '0'), '.') AS unit_price,
  rtrim(rtrim(printf('%lld.%08lld', fee_scaled / 100000000, fee_scaled % 100000000), '0'), '.') AS fee,
  fee_currency,
  rtrim(rtrim(printf('%lld.%08lld', total_amount_scaled / 100000000, total_amount_scaled % 100000000), '0'), '.') AS total_amount,
  recorded_at
FROM investment_trades;
