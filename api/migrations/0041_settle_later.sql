-- 不急的改动留到早上一起算(README「算法」)。D1 线上一条语句最多 5 个 UNION 分支,这里没有 UNION

-- 1) 去掉"改人物就把他的每一天标脏"的触发器,改成早上比对 people.score_sig(先删触发器,下面改 visibility 才不会标脏一大片)
DROP TRIGGER IF EXISTS trg_derive_person_upd;

-- 2) 少显示并进普通(收藏 = 多显示)
UPDATE people SET visibility = 'normal' WHERE visibility = 'less';

-- 3) 照片分上次用的人物状态:0 不是关键人物 / 1 关键但没命名没收藏 / 2 关键且命名(按旧口径初始化:收藏还没算进去,
--    这样早上第一次比对时,收藏了但没命名的关键人物、原来少显示的人会被重算)
ALTER TABLE people ADD COLUMN score_sig INTEGER NOT NULL DEFAULT 0;
UPDATE people SET score_sig = CASE WHEN is_key = 1 THEN 1 + (name IS NOT NULL) ELSE 0 END;

-- 4) 脏日期分急和不急:入库、写入分析结果是急的(白天两分钟后就算),其余留到早上
ALTER TABLE derive_dirty ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER IF EXISTS trg_derive_asset_ins;
CREATE TRIGGER trg_derive_asset_ins AFTER INSERT ON assets BEGIN
  INSERT INTO derive_dirty (day, marked_at, urgent) VALUES ((NEW.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 1)
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at, urgent = 1;
END;
DROP TRIGGER IF EXISTS trg_derive_analysis_ins;
CREATE TRIGGER trg_derive_analysis_ins AFTER INSERT ON asset_analysis BEGIN
  INSERT INTO derive_dirty (day, marked_at, urgent) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 1 FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at, urgent = 1;
END;
DROP TRIGGER IF EXISTS trg_derive_analysis_upd;
CREATE TRIGGER trg_derive_analysis_upd AFTER UPDATE ON asset_analysis BEGIN
  INSERT INTO derive_dirty (day, marked_at, urgent) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), 1 FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at, urgent = 1;
END;
