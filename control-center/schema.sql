-- Control Center database (Cloudflare D1). Safe to run again: it only adds what is missing.
-- It never holds balances, transactions, account numbers, tokens or keys.

-- The latest answer from each adapter.
CREATE TABLE IF NOT EXISTS snapshots (
  adapter TEXT PRIMARY KEY, at INTEGER NOT NULL, good_at INTEGER, ms INTEGER, error TEXT, fails INTEGER NOT NULL DEFAULT 0, data TEXT
);
-- One row per service per check, for uptime. Kept 14 days.
CREATE TABLE IF NOT EXISTS checks (at INTEGER NOT NULL, service TEXT NOT NULL, ok INTEGER NOT NULL, ms INTEGER, PRIMARY KEY (service, at)) WITHOUT ROWID;
-- Daily totals. Kept 13 months.
CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, service TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (day, service, metric)) WITHOUT ROWID;
-- Agent and sync runs with their steps. Kept 14 days.
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, service TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, ms INTEGER, data TEXT NOT NULL) WITHOUT ROWID;
-- Cleaned system log. Kept 14 days.
CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, level TEXT NOT NULL, service TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL, cid TEXT);
-- Every sign-in-only action. Kept 90 days.
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, result TEXT NOT NULL, cid TEXT);
-- Refused requests, counted per hour and reason. No addresses are kept. Kept 90 days.
CREATE TABLE IF NOT EXISTS refusals (hour INTEGER NOT NULL, reason TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (hour, reason)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS alerts (key TEXT PRIMARY KEY, level TEXT NOT NULL, title TEXT NOT NULL, detail TEXT, page TEXT, opened_at INTEGER NOT NULL, seen_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Request limits and one-time action tokens. Cleared as they expire.
CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, until INTEGER NOT NULL) WITHOUT ROWID;
