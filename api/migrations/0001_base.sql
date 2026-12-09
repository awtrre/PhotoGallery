-- 基础表(原来手动执行的 schema.sql)。都带 IF NOT EXISTS:已经有这些表的库再跑一遍不会出错
CREATE TABLE IF NOT EXISTS assets (
  id           TEXT PRIMARY KEY,        -- 2026/12/2026-12-02-5
  kind         TEXT NOT NULL,           -- photo / live / video
  key_original TEXT NOT NULL,           -- Photos/2026/12/2026-12-02-5-live.heic
  key_video    TEXT,                    -- 原 mov 路径(live/video)
  taken_at     INTEGER NOT NULL,
  width        INTEGER,
  height       INTEGER,
  duration_ms  INTEGER,
  favorite     INTEGER NOT NULL DEFAULT 0,
  archived     INTEGER NOT NULL DEFAULT 0,
  ai_status    TEXT NOT NULL DEFAULT 'pending',
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feed ON assets (archived, taken_at DESC, id);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT, 
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS asset_tags (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  tag_id   INTEGER NOT NULL REFERENCES tags(id),
  source   TEXT NOT NULL DEFAULT 'ai',  -- ai / manual
  PRIMARY KEY (asset_id, tag_id)
);

CREATE TABLE IF NOT EXISTS albums (
  id TEXT PRIMARY KEY, 
  name TEXT NOT NULL,
  cover_asset_id TEXT, 
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS album_assets (
  album_id TEXT NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  PRIMARY KEY (album_id, asset_id)
);