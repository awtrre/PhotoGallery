-- 共用底层的派生结果(README「算法」)。按逻辑日增量重算:
-- 照片有变化 → 触发器把它所在的逻辑日记进 derive_dirty → 队列里的 derive 任务只重算这些天,整天的行删掉重写。
-- 逻辑日 = (taken_at - 4 小时) / 1 天(整数除法),凌晨 4 点前拍的算前一天

-- 近重复组(连拍):group_id = 组里第一张的 id;is_rep = 每组的代表,精选和回忆每组最多用一张
CREATE TABLE dup_groups (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL,
  is_rep   INTEGER NOT NULL
);
CREATE INDEX idx_dup_groups_group ON dup_groups (group_id);

-- 瞬间:一个逻辑日里按时间间隔、地点、画面切成的一段
CREATE TABLE moments (
  id          TEXT PRIMARY KEY,     -- 'm-' + 第一张的 asset_id
  day         INTEGER NOT NULL,
  start_at    INTEGER NOT NULL,
  end_at      INTEGER NOT NULL,
  photo_count INTEGER NOT NULL,
  group_count INTEGER NOT NULL,
  dated       INTEGER NOT NULL,     -- 1 = 只有日期、没有可靠时刻的照片拼成的
  place       TEXT,                 -- 主要地点(同 assets.location 的 JSON)
  centroid    BLOB,                 -- 中心向量(同 asset_analysis.clip 的格式)
  novelty     REAL,                 -- 到近 90 天其他瞬间中心的平均距离(去均值)
  score       REAL NOT NULL         -- 显著性 0~1
);
CREATE INDEX idx_moments_day ON moments (day);

-- 每张照片的派生值
CREATE TABLE asset_derived (
  asset_id       TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  moment_id      TEXT NOT NULL,
  day            INTEGER NOT NULL,
  place_inferred TEXT,              -- 没有地点时从同一天前后 3 小时内的照片借来的(不写回 assets.location,不上地图)
  photo_score    REAL,              -- 照片分 0~1;不参与的为 NULL
  eligible       INTEGER NOT NULL,  -- 是否参与精选 / 回忆
  uniq           REAL,              -- 独特性原始值(到最近 10 个其他瞬间中心的平均距离),算百分位用
  parts          TEXT               -- 照片分各项(JSON),校准用
);
CREATE INDEX idx_asset_derived_moment ON asset_derived (moment_id);
CREATE INDEX idx_asset_derived_day ON asset_derived (day);

-- 要重算的逻辑日。marked_at 每次标记都刷新:重算开始后又被标记的天,重算完不会被误删
CREATE TABLE derive_dirty (
  day       INTEGER PRIMARY KEY,
  marked_at INTEGER NOT NULL
);

-- 照片的增删改 → 标记所在的逻辑日(改了时间的,新旧两天都标)
CREATE TRIGGER trg_derive_asset_ins AFTER INSERT ON assets BEGIN
  INSERT INTO derive_dirty (day, marked_at) VALUES ((NEW.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
CREATE TRIGGER trg_derive_asset_del AFTER DELETE ON assets BEGIN
  INSERT INTO derive_dirty (day, marked_at) VALUES ((OLD.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
CREATE TRIGGER trg_derive_asset_upd AFTER UPDATE OF taken_at, time_src, category, archived, favorite, location, caption, meta, width, height ON assets BEGIN
  INSERT INTO derive_dirty (day, marked_at) VALUES ((OLD.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
  INSERT INTO derive_dirty (day, marked_at) VALUES ((NEW.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;

-- 分析结果(向量、美学、人脸)写入或更新
CREATE TRIGGER trg_derive_analysis_ins AFTER INSERT ON asset_analysis BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
CREATE TRIGGER trg_derive_analysis_upd AFTER UPDATE ON asset_analysis BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;

-- 加进 / 移出手动相册(隐式偏好)
CREATE TRIGGER trg_derive_album_ins AFTER INSERT ON album_assets BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
CREATE TRIGGER trg_derive_album_del AFTER DELETE ON album_assets BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = OLD.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
