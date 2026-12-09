-- 偏好只看「看过没有」和「分享 / 下载过没有」,不再数次数,也不再记放大、详情、播放、复制、停留、修改、从回忆里移出(README「算法」)。
-- 照片分只在第一次看、第一次分享时变,触发器跟着简化;权重不再自动校准(原 13.6),删掉留下的校准记录
DROP TRIGGER IF EXISTS trg_derive_usage_upd;
CREATE TRIGGER trg_derive_usage_upd AFTER UPDATE OF viewed_at, shares ON asset_usage
  WHEN (OLD.viewed_at IS NULL AND NEW.viewed_at IS NOT NULL) OR (OLD.shares = 0 AND NEW.shares > 0)
BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
DELETE FROM app_state WHERE key IN ('score_weights', 'score_weights_log');
