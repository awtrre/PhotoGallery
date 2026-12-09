-- 回忆按天增量(README「算法」):
-- memory_days 每个逻辑日一行摘要(参与照片的张数、分、瞬间、城市、同框的人、最像的主题),回忆每天只读摘要找候选,
-- 只给"用到的那几天指纹变了"的候选读照片重新选;memory_dirty 记哪几天的摘要要重算(下面的触发器自动标)。
CREATE TABLE IF NOT EXISTS memory_days (
  day  INTEGER PRIMARY KEY,
  fp   TEXT NOT NULL,   -- 这天参与照片和瞬间的指纹:变了,用到这天的候选重新选片
  data TEXT NOT NULL,   -- 摘要 JSON(见 memories.ts 的 DaySum)
  hist TEXT NOT NULL    -- 这天对各主题相似度分布的贡献(全库分布 = 各天之和,存在 app_state('memory_themes'))
);
CREATE TABLE IF NOT EXISTS memory_dirty (
  day       INTEGER PRIMARY KEY,
  marked_at INTEGER NOT NULL
);
-- 每条回忆选好照片时的 [照片质量, 瞬间显著性, 跨度]:没重新选片的不用再读照片也能每天重新打分
ALTER TABLE memories ADD COLUMN stats TEXT;

-- 派生结果(照片分、瞬间、重复组代表、主题相似度、所在的天)变了 → 新旧两天都标
CREATE TRIGGER trg_memory_derived_ins AFTER INSERT ON asset_derived BEGIN
  INSERT INTO memory_dirty (day, marked_at) VALUES (NEW.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;
CREATE TRIGGER trg_memory_derived_del AFTER DELETE ON asset_derived BEGIN
  INSERT INTO memory_dirty (day, marked_at) VALUES (OLD.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;
CREATE TRIGGER trg_memory_derived_upd AFTER UPDATE ON asset_derived BEGIN
  INSERT INTO memory_dirty (day, marked_at) VALUES (OLD.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
  INSERT INTO memory_dirty (day, marked_at) VALUES (NEW.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;

-- 瞬间(显著性、新鲜度、地点)变了
CREATE TRIGGER trg_memory_moment_ins AFTER INSERT ON moments BEGIN
  INSERT INTO memory_dirty (day, marked_at) VALUES (NEW.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;
CREATE TRIGGER trg_memory_moment_del AFTER DELETE ON moments BEGIN
  INSERT INTO memory_dirty (day, marked_at) VALUES (OLD.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;
CREATE TRIGGER trg_memory_moment_upd AFTER UPDATE ON moments BEGIN
  INSERT INTO memory_dirty (day, marked_at) VALUES (OLD.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
  INSERT INTO memory_dirty (day, marked_at) VALUES (NEW.day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;

-- 脸归到了别人 / 新认出 / 去掉(人物、你和 TA、常一起的人)
CREATE TRIGGER trg_memory_face_upd AFTER UPDATE OF person_id ON faces WHEN OLD.person_id IS NOT NEW.person_id BEGIN
  INSERT INTO memory_dirty (day, marked_at) SELECT day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM asset_derived WHERE asset_id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;
CREATE TRIGGER trg_memory_face_ins AFTER INSERT ON faces WHEN NEW.person_id IS NOT NULL BEGIN
  INSERT INTO memory_dirty (day, marked_at) SELECT day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM asset_derived WHERE asset_id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;
CREATE TRIGGER trg_memory_face_del AFTER DELETE ON faces WHEN OLD.person_id IS NOT NULL BEGIN
  INSERT INTO memory_dirty (day, marked_at) SELECT day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM asset_derived WHERE asset_id = OLD.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;

-- 照片本身:地点、归档、时间、是不是视频(派生结果不一定跟着变,比如只改了地点)
CREATE TRIGGER trg_memory_asset_upd AFTER UPDATE OF location, archived, taken_at, kind ON assets
WHEN OLD.location IS NOT NEW.location OR OLD.archived IS NOT NEW.archived OR OLD.taken_at IS NOT NEW.taken_at OR OLD.kind IS NOT NEW.kind BEGIN
  INSERT INTO memory_dirty (day, marked_at) SELECT day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM asset_derived WHERE asset_id = NEW.id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;

-- 分析结果里回忆用到的:人脸数、图片向量模型
CREATE TRIGGER trg_memory_analysis_upd AFTER UPDATE OF face_count, clip_model ON asset_analysis
WHEN OLD.face_count IS NOT NEW.face_count OR OLD.clip_model IS NOT NEW.clip_model BEGIN
  INSERT INTO memory_dirty (day, marked_at) SELECT day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM asset_derived WHERE asset_id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at WHERE memory_dirty.marked_at IS NOT excluded.marked_at;
END;

-- 回填:所有有照片或瞬间的天都算一遍摘要
INSERT INTO memory_dirty (day, marked_at) SELECT day, 0 FROM asset_derived UNION SELECT day, 0 FROM moments;
