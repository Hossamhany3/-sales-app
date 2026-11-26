-- Sales Manager sync schema (D1 / SQLite)
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  pair_code TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  platform TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_seen TEXT
);

CREATE INDEX IF NOT EXISTS idx_devices_workspace ON devices(workspace_id);

CREATE TABLE IF NOT EXISTS ops (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op_id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_role TEXT NOT NULL DEFAULT 'member',
  ts TEXT NOT NULL,
  store TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_ops_workspace_seq ON ops(workspace_id, seq);
CREATE UNIQUE INDEX IF NOT EXISTS idx_workspaces_code ON workspaces(pair_code);

CREATE TABLE IF NOT EXISTS pair_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  workspace_id TEXT,
  action TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pair_attempts_ip ON pair_attempts(ip_hash, action, ts);
CREATE INDEX IF NOT EXISTS idx_pair_attempts_ws ON pair_attempts(workspace_id, ts);

CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'full',
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_workspace_ts ON snapshots(workspace_id, ts DESC);
