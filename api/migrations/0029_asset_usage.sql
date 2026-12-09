-- 每张照片被用过的情况(隐式偏好,README「算法」):在查看器里看过几次、最后一次什么时候看的、分享或下载过几次。
-- 取代 recently_viewed:Recently Viewed 就是按 viewed_at 从新到旧的前 1000 张;查看次数不再随裁剪丢掉,每看一张也不用再裁表。
-- 分享和下载不分开记:两者都经过 /api/assets/download(苹果设备分享时先把原文件下到内存再弹系统分享栏,其他情况直接下载)
CREATE TABLE asset_usage (
  asset_id  TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  views     INTEGER NOT NULL DEFAULT 0,
  viewed_at INTEGER,                    -- 最后一次在查看器里看的时间;没看过为 NULL
  shares    INTEGER NOT NULL DEFAULT 0  -- 分享或下载
);
CREATE INDEX idx_asset_usage_viewed ON asset_usage (viewed_at DESC) WHERE viewed_at IS NOT NULL;

-- 搬过来:recently_viewed 里还在的照片记 1 次查看,时间照旧
INSERT INTO asset_usage (asset_id, views, viewed_at) SELECT asset_id, 1, viewed_at FROM recently_viewed WHERE asset_id IN (SELECT id FROM assets);
DROP TABLE recently_viewed;

-- 照片分只在这几个时刻变:第一次用到、看满 3 次、第一次分享或下载。只在这时把所在逻辑日记进 derive_dirty,平时看一次不标
CREATE TRIGGER trg_derive_usage_ins AFTER INSERT ON asset_usage BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
CREATE TRIGGER trg_derive_usage_upd AFTER UPDATE OF views, shares ON asset_usage
  WHEN (OLD.views < 3 AND NEW.views >= 3) OR (OLD.views = 0 AND NEW.views > 0) OR (OLD.shares = 0 AND NEW.shares > 0)
BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
