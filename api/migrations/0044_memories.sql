-- 0044:Memories(README「算法」)。每天派生计算做完后重算候选、按节奏上架(算法见 src/memories.ts)。只新增表,不改已有数据。
-- id = 类型 + 关键(trip:旅行 id、person:12、person:12:2025、with:12、otd:2026-12-07、event:瞬间 id、theme:food:2025、season:2025-summer、month:2026-11),重算时不变。
-- ref:关联的人物 id / 旅行 id / 主题(冷却用);asset_ids:选好的照片(按时间排,JSON 数组);excluded:你从这条回忆里移出的照片。
-- status:candidate = 还没上架 / shown = 上过架(shown_at 不满 30 天的在 Collections 里)/ hidden = 你删掉的,以后不再出。
-- 在架的、隐藏的重算时不改;没再生成的候选删掉,上过架的留着(冷却、180 天后再出要用)。
CREATE TABLE IF NOT EXISTS memories (
  id         TEXT PRIMARY KEY,
  type       TEXT NOT NULL,
  ref        TEXT,
  title      TEXT NOT NULL,
  subtitle   TEXT,
  start_day  INTEGER NOT NULL,
  end_day    INTEGER NOT NULL,
  score      REAL NOT NULL,
  cover_id   TEXT,
  asset_ids  TEXT NOT NULL DEFAULT '[]',
  excluded   TEXT NOT NULL DEFAULT '[]',
  status     TEXT NOT NULL DEFAULT 'candidate',
  shown_at   INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_shown ON memories (shown_at) WHERE status = 'shown';
