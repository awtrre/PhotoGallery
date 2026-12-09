-- 白天不再派生(README「算法」):入库、写入分析结果也和其他改动一样,只标脏、早上一起算,
-- 不再分急和不急。三个触发器改回不写 urgent,再去掉这一列。D1 线上一条语句最多 5 个 UNION 分支,这里没有 UNION
DROP TRIGGER IF EXISTS trg_derive_asset_ins;
CREATE TRIGGER trg_derive_asset_ins AFTER INSERT ON assets BEGIN
  INSERT INTO derive_dirty (day, marked_at) VALUES ((NEW.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
DROP TRIGGER IF EXISTS trg_derive_analysis_ins;
CREATE TRIGGER trg_derive_analysis_ins AFTER INSERT ON asset_analysis BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
DROP TRIGGER IF EXISTS trg_derive_analysis_upd;
CREATE TRIGGER trg_derive_analysis_upd AFTER UPDATE ON asset_analysis BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
ALTER TABLE derive_dirty DROP COLUMN urgent;
