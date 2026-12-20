-- ScrubFix D1 Schema: Request Metrics + Self-Serve Base USDC Prepaid API Keys

CREATE TABLE IF NOT EXISTS request_metrics (
  day TEXT NOT NULL,
  route TEXT NOT NULL,
  paid_calls INTEGER NOT NULL DEFAULT 0,
  free_calls INTEGER NOT NULL DEFAULT 0,
  challenges_402 INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  revenue_micro_usdc INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, route)
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash TEXT PRIMARY KEY,
  key_prefix TEXT NOT NULL,
  balance_micro_usdc INTEGER NOT NULL DEFAULT 0,
  total_deposited_micro_usdc INTEGER NOT NULL DEFAULT 0,
  total_spent_micro_usdc INTEGER NOT NULL DEFAULT 0,
  calls_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS usdc_claims (
  tx_hash TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  payer_address TEXT NOT NULL,
  amount_micro_usdc INTEGER NOT NULL,
  claimed_at TEXT NOT NULL
);
