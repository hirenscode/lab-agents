CREATE TABLE IF NOT EXISTS ledger_transactions (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  agent_id INTEGER NOT NULL,
  approval_id INTEGER NOT NULL UNIQUE REFERENCES approvals(id),
  ledger TEXT NOT NULL,
  occurred_on TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor != 0 AND amount_minor BETWEEN -9999999999999 AND 9999999999999),
  currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  reference TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  FOREIGN KEY (agent_id, owner_id) REFERENCES agents(id, owner_id)
) STRICT;

CREATE INDEX IF NOT EXISTS ledger_transactions_owner_ledger ON ledger_transactions(owner_id, ledger, id DESC);
