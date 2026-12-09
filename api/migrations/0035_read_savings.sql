-- 0035:省 D1 读量(只加计数表、触发器和索引,不改已有数据)。
-- 1) analysis_counts:每种模型组合分析过多少张。分析进度(/api/analysis/status)原来每次都数一遍 asset_analysis(约 7000 行),改成读这张表的一行。
--    靠触发器维护:写入 +1、删除(含删照片时的级联删除)-1、改模型时旧的 -1 新的 +1。建表时按现有数据数一次。
-- 2) idx_asset_derived_pick:参与的每组代表(eligible = 1 AND is_rep = 1)。A/B 出题、精选候选原来要扫整张 asset_derived。
CREATE TABLE IF NOT EXISTS analysis_counts (
  clip_model TEXT NOT NULL,
  face_model TEXT NOT NULL,
  n          INTEGER NOT NULL,
  PRIMARY KEY (clip_model, face_model)
);
INSERT INTO analysis_counts (clip_model, face_model, n)
  SELECT clip_model, face_model, COUNT(*) FROM asset_analysis GROUP BY clip_model, face_model
  ON CONFLICT(clip_model, face_model) DO UPDATE SET n = excluded.n;

CREATE TRIGGER IF NOT EXISTS trg_analysis_counts_ins AFTER INSERT ON asset_analysis BEGIN
  INSERT INTO analysis_counts (clip_model, face_model, n) VALUES (NEW.clip_model, NEW.face_model, 1)
    ON CONFLICT(clip_model, face_model) DO UPDATE SET n = n + 1;
END;
CREATE TRIGGER IF NOT EXISTS trg_analysis_counts_del AFTER DELETE ON asset_analysis BEGIN
  UPDATE analysis_counts SET n = n - 1 WHERE clip_model = OLD.clip_model AND face_model = OLD.face_model;
END;
CREATE TRIGGER IF NOT EXISTS trg_analysis_counts_upd AFTER UPDATE OF clip_model, face_model ON asset_analysis BEGIN
  UPDATE analysis_counts SET n = n - 1 WHERE clip_model = OLD.clip_model AND face_model = OLD.face_model;
  INSERT INTO analysis_counts (clip_model, face_model, n) VALUES (NEW.clip_model, NEW.face_model, 1)
    ON CONFLICT(clip_model, face_model) DO UPDATE SET n = n + 1;
END;

CREATE INDEX IF NOT EXISTS idx_asset_derived_pick ON asset_derived (eligible, is_rep, asset_id);
