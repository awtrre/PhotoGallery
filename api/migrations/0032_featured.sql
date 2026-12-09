-- 精选队列(README「算法」):全库轮换,每天派生计算做完后加一批(约 10 张)。
-- added_at = 加进队列的时间(30 天内进过的不再抽,再次抽中时刷新);removed = 1 被你从精选里移除,永远不再抽
CREATE TABLE featured (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL,
  removed  INTEGER NOT NULL DEFAULT 0
);
-- 精选网格取最新的 60 张(没被移除的)
CREATE INDEX idx_featured_added ON featured (added_at DESC) WHERE removed = 0;
