-- Recently Viewed:在查看器里看过的照片和最近一次查看的时间(毫秒),各设备共用。由 POST /api/assets/viewed 写入,只留最近 1000 张
CREATE TABLE IF NOT EXISTS recently_viewed (
  asset_id TEXT PRIMARY KEY,
  viewed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recently_viewed_at ON recently_viewed (viewed_at DESC);
