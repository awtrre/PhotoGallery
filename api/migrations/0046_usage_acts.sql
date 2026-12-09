-- 隐式偏好多采几种行为(README「算法」):查看器里放大、打开详情、播放(长按 Live / 视频看过一半)、复制、停留久,
-- 改时间 / 地点 / 说明(服务端改的时候记),从回忆里移出(负向)。acted_at = 最后一次「主动用过」的时间(放大、播放、复制、修改、分享),权重校准时判断是不是加入精选之后才用的
ALTER TABLE asset_usage ADD COLUMN zooms   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN infos   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN plays   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN copies  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN lingers INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN edits   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN rejects INTEGER NOT NULL DEFAULT 0;
ALTER TABLE asset_usage ADD COLUMN acted_at INTEGER;

-- 照片分只在某一项从 0 变成有(放大还有满 3 次、查看满 3 次)时才会变,只在这时标脏
DROP TRIGGER IF EXISTS trg_derive_usage_upd;
CREATE TRIGGER trg_derive_usage_upd AFTER UPDATE ON asset_usage
  WHEN (OLD.views < 3 AND NEW.views >= 3) OR (OLD.views = 0 AND NEW.views > 0) OR (OLD.shares = 0 AND NEW.shares > 0)
    OR (OLD.zooms = 0 AND NEW.zooms > 0) OR (OLD.zooms < 3 AND NEW.zooms >= 3) OR (OLD.infos = 0 AND NEW.infos > 0)
    OR (OLD.plays = 0 AND NEW.plays > 0) OR (OLD.copies = 0 AND NEW.copies > 0) OR (OLD.lingers = 0 AND NEW.lingers > 0)
    OR (OLD.edits = 0 AND NEW.edits > 0) OR (OLD.rejects = 0 AND NEW.rejects > 0)
BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
