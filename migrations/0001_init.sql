-- RUNAM Online Cloudflare D1 schema
-- Initial schema migration. Apply only to a NEW D1 database.
-- Do not run against production until data backup and migration plan are approved.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runam_users (
  username TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin','staff')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS runam_customers (
  code TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS runam_products (
  code TEXT PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS runam_tickets (
  owner_username TEXT NOT NULL,
  ticket_id TEXT NOT NULL,
  ticket_no TEXT NOT NULL UNIQUE,
  delivery_date TEXT,
  delivery_month TEXT NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (owner_username, ticket_id),
  FOREIGN KEY (owner_username) REFERENCES runam_users(username)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_runam_ticket_no ON runam_tickets(ticket_no);
CREATE INDEX IF NOT EXISTS idx_runam_month_date
  ON runam_tickets(delivery_month, delivery_date);
CREATE INDEX IF NOT EXISTS idx_runam_created
  ON runam_tickets(created_at);

CREATE TABLE IF NOT EXISTS runam_ticket_shares (
  token_hash TEXT PRIMARY KEY NOT NULL,
  owner_username TEXT NOT NULL,
  ticket_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  FOREIGN KEY (owner_username, ticket_id)
    REFERENCES runam_tickets(owner_username, ticket_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_runam_ticket_shares_ticket
  ON runam_ticket_shares(owner_username, ticket_id, revoked_at);

CREATE TABLE IF NOT EXISTS runam_sequences (
  period TEXT PRIMARY KEY NOT NULL,
  next_value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runam_settings (
  settings_id INTEGER PRIMARY KEY NOT NULL,
  payload TEXT NOT NULL CHECK (json_valid(payload)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS runam_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT CHECK (after_json IS NULL OR json_valid(after_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_runam_audit_created ON runam_audit(created_at);

CREATE TABLE IF NOT EXISTS runam_bootstrap_guard (
  guard_id INTEGER PRIMARY KEY NOT NULL,
  bootstrap_complete INTEGER NOT NULL DEFAULT 0 CHECK (bootstrap_complete IN (0,1))
);

-- Worker sessions are stored separately from business records and expire by timestamp.
CREATE TABLE IF NOT EXISTS runam_sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runam_sessions_expiry ON runam_sessions(expires_at);

INSERT OR IGNORE INTO runam_bootstrap_guard (guard_id, bootstrap_complete) VALUES (1, 0);
