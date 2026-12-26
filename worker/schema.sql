-- Lanternfall run log (D1 / SQLite). One row per opted-in, finished night.
-- No name, email, IP address or user agent is stored.
CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at TEXT    NOT NULL,          -- ISO time, server clock
  record_v    INTEGER NOT NULL,
  spec        TEXT    NOT NULL,
  seed        INTEGER NOT NULL,
  mode        TEXT    NOT NULL CHECK (mode IN ('race', 'coop')),
  agent_brain TEXT    NOT NULL,
  human       TEXT    NOT NULL,          -- 900 digits, one action per tick
  agent       TEXT    NOT NULL,
  human_score INTEGER NOT NULL,
  agent_score INTEGER NOT NULL,
  anon_id     TEXT    NOT NULL,          -- random UUID made in the player's browser on opt-in
  shade_brain TEXT,                      -- record v3+: the Shade brain id; NULL (scripted Shades) for v1/v2
  verified    INTEGER NOT NULL DEFAULT 0 -- set to 1 by the offline replay check (BC data pipeline, Week 6)
);
CREATE UNIQUE INDEX IF NOT EXISTS runs_dedupe ON runs (anon_id, seed, mode, human);
CREATE INDEX IF NOT EXISTS runs_anon_time ON runs (anon_id, received_at);
