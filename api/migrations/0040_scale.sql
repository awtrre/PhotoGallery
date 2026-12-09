-- 0040:规模化(README「算法」)。平时的读量只和变化量有关:每天摘要、任务表、计数都由触发器或派生计算增量维护。
-- 只加表、列、索引、触发器;一次性按现有数据补任务和计数(读全库一次)。day_stats / stat_totals 由 POST /api/admin/stats/rebuild 回填。

-- 1) 每天一份摘要:这天对全库 9 个分布的贡献(稀疏直方图)和图片向量之和;stat_totals('all') 是全部天加起来(稠密)
CREATE TABLE IF NOT EXISTS day_stats (
  day        INTEGER PRIMARY KEY,
  n          INTEGER NOT NULL,   -- 这天已分析(当前图片向量模型)的照片数
  vsum       BLOB,               -- 这些照片图片向量之和,float32 × 512
  hist       TEXT NOT NULL,      -- {"util": [[格, 个数, 等于下沿的个数], ...], ...}
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stat_totals (
  k          TEXT PRIMARY KEY,   -- 'all'
  model      TEXT NOT NULL,      -- 图片向量模型(换了就要重建)
  n          INTEGER NOT NULL,
  vsum       BLOB,               -- float64 × 512
  hist       TEXT NOT NULL,      -- {"util": {"n": [...], "eq": [...]}, ...}
  updated_at INTEGER NOT NULL
);

-- 全库瞬间中心按 32 天一块打包(独特性要和所有瞬间比;读块数,不读瞬间数)。cens = 每个瞬间 516 字节(同 clip 列的格式)拼起来
CREATE TABLE IF NOT EXISTS moment_packs (
  block INTEGER PRIMARY KEY,   -- floor(逻辑日 / 32)
  ids   TEXT NOT NULL,         -- 瞬间 id 的 JSON 数组
  days  TEXT NOT NULL,         -- 对应的逻辑日
  cens  BLOB NOT NULL
);
-- 原来的两个缓存被每天摘要替掉
DELETE FROM app_state WHERE key IN ('derive_stats', 'derive_uniq');

-- 2) 精选候选按照片分从高往低读(原来扫全部参与的代表);A/B 页去掉后 idx_asset_derived_pick 没人用了
CREATE INDEX IF NOT EXISTS idx_asset_derived_score ON asset_derived (eligible, is_rep, photo_score);
DROP INDEX IF EXISTS idx_asset_derived_pick;

-- 3) 标签列表只给前 200 个
CREATE INDEX IF NOT EXISTS idx_tag_counts_active ON tag_counts (active);

-- 4) 待办任务由触发器维护(原来每天 cron 扫全库补)。analyze 的 payload 是排序键:未归档在前、拍摄时间新的在前(倒序读)
CREATE INDEX IF NOT EXISTS idx_tasks_payload ON tasks (type, payload);

DROP TRIGGER IF EXISTS trg_tasks_asset_ins;
CREATE TRIGGER trg_tasks_asset_ins AFTER INSERT ON assets BEGIN
  DELETE FROM tasks WHERE type = 'tag' AND target = NEW.id AND NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE EXISTS (SELECT 1 FROM assets WHERE id = NEW.id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'geo', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE NEW.location IS NULL AND CASE WHEN json_valid(NEW.meta) THEN json_extract(NEW.meta, '$.lat') END IS NOT NULL AND CASE WHEN json_valid(NEW.meta) THEN json_extract(NEW.meta, '$.lon') END IS NOT NULL;
  INSERT OR IGNORE INTO tasks (type, target, payload, created_at) VALUES ('analyze', NEW.id, printf('%d:%015d:%s', 1 - NEW.archived, NEW.taken_at, NEW.id), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));
END;
DROP TRIGGER IF EXISTS trg_tasks_asset_del;
CREATE TRIGGER trg_tasks_asset_del AFTER DELETE ON assets BEGIN
  DELETE FROM tasks WHERE type IN ('tag', 'geo', 'analyze') AND target = OLD.id;
END;
DROP TRIGGER IF EXISTS trg_tasks_asset_cat;
CREATE TRIGGER trg_tasks_asset_cat AFTER UPDATE OF category ON assets WHEN OLD.category IS NOT NEW.category BEGIN
  DELETE FROM tasks WHERE type = 'tag' AND target = NEW.id AND NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE EXISTS (SELECT 1 FROM assets WHERE id = NEW.id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.id))));
END;
DROP TRIGGER IF EXISTS trg_tasks_asset_geo;
CREATE TRIGGER trg_tasks_asset_geo AFTER UPDATE OF location, meta ON assets BEGIN
  DELETE FROM tasks WHERE type = 'geo' AND target = NEW.id AND NOT (NEW.location IS NULL AND CASE WHEN json_valid(NEW.meta) THEN json_extract(NEW.meta, '$.lat') END IS NOT NULL AND CASE WHEN json_valid(NEW.meta) THEN json_extract(NEW.meta, '$.lon') END IS NOT NULL);
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'geo', NEW.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE NEW.location IS NULL AND CASE WHEN json_valid(NEW.meta) THEN json_extract(NEW.meta, '$.lat') END IS NOT NULL AND CASE WHEN json_valid(NEW.meta) THEN json_extract(NEW.meta, '$.lon') END IS NOT NULL;
END;
DROP TRIGGER IF EXISTS trg_tasks_asset_sort;
CREATE TRIGGER trg_tasks_asset_sort AFTER UPDATE OF archived, taken_at ON assets WHEN OLD.archived IS NOT NEW.archived OR OLD.taken_at IS NOT NEW.taken_at BEGIN
  UPDATE tasks SET payload = printf('%d:%015d:%s', 1 - NEW.archived, NEW.taken_at, NEW.id) WHERE type = 'analyze' AND target = NEW.id;
END;
DROP TRIGGER IF EXISTS trg_tasks_tag_ins;
CREATE TRIGGER trg_tasks_tag_ins AFTER INSERT ON asset_tags BEGIN
  DELETE FROM tasks WHERE type = 'tag' AND target = NEW.asset_id AND NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.asset_id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', NEW.asset_id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE EXISTS (SELECT 1 FROM assets WHERE id = NEW.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.asset_id))));
END;
DROP TRIGGER IF EXISTS trg_tasks_tag_del;
CREATE TRIGGER trg_tasks_tag_del AFTER DELETE ON asset_tags BEGIN
  DELETE FROM tasks WHERE type = 'tag' AND target = OLD.asset_id AND NOT EXISTS (SELECT 1 FROM assets WHERE id = OLD.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = OLD.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = OLD.asset_id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', OLD.asset_id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE EXISTS (SELECT 1 FROM assets WHERE id = OLD.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = OLD.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = OLD.asset_id))));
END;
DROP TRIGGER IF EXISTS trg_tasks_dockind_ins;
CREATE TRIGGER trg_tasks_dockind_ins AFTER INSERT ON asset_doc_kinds BEGIN
  DELETE FROM tasks WHERE type = 'tag' AND target = NEW.asset_id AND NOT EXISTS (SELECT 1 FROM assets WHERE id = NEW.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.asset_id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', NEW.asset_id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE EXISTS (SELECT 1 FROM assets WHERE id = NEW.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = NEW.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = NEW.asset_id))));
END;
DROP TRIGGER IF EXISTS trg_tasks_dockind_del;
CREATE TRIGGER trg_tasks_dockind_del AFTER DELETE ON asset_doc_kinds BEGIN
  DELETE FROM tasks WHERE type = 'tag' AND target = OLD.asset_id AND NOT EXISTS (SELECT 1 FROM assets WHERE id = OLD.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = OLD.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = OLD.asset_id))));
  INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'tag', OLD.asset_id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) WHERE EXISTS (SELECT 1 FROM assets WHERE id = OLD.asset_id AND (category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = OLD.asset_id) OR (category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = OLD.asset_id))));
END;
-- 写入分析结果:待分析任务完成(换模型后由代码整库补一次,见 app_state('analyze_models'))
DROP TRIGGER IF EXISTS trg_tasks_analysis_ins;
CREATE TRIGGER trg_tasks_analysis_ins AFTER INSERT ON asset_analysis BEGIN
  DELETE FROM tasks WHERE type = 'analyze' AND target = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_tasks_analysis_upd;
CREATE TRIGGER trg_tasks_analysis_upd AFTER UPDATE ON asset_analysis BEGIN
  DELETE FROM tasks WHERE type = 'analyze' AND target = NEW.asset_id;
END;

-- 按现有数据补一次(和原来每天 cron 做的一样)
INSERT OR IGNORE INTO tasks (type, target, created_at)
  SELECT 'tag', a.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets a
  WHERE a.category IS NULL OR NOT EXISTS (SELECT 1 FROM asset_tags WHERE asset_id = a.id) OR (a.category = '文档' AND NOT EXISTS (SELECT 1 FROM asset_doc_kinds WHERE asset_id = a.id));
INSERT OR IGNORE INTO tasks (type, target, created_at) SELECT 'geo', a.id, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets a WHERE a.location IS NULL AND CASE WHEN json_valid(a.meta) THEN json_extract(a.meta, '$.lat') END IS NOT NULL AND CASE WHEN json_valid(a.meta) THEN json_extract(a.meta, '$.lon') END IS NOT NULL;

-- 5) Collections 各项张数(原来每次 COUNT 扫一遍)。文档子类的 key 是 'kind:' || kind
CREATE TABLE IF NOT EXISTS asset_counts (
  key TEXT PRIMARY KEY,
  n   INTEGER NOT NULL DEFAULT 0
);
-- D1 远端一条语句最多 5 个 UNION 分支,所以每个 key 单独一条
INSERT INTO asset_counts (key, n) SELECT 'favorites', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.favorite = 1) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'videos', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.kind = 'video') ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'screenshots', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.category = '截图') ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'live', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.kind = 'live') ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'archive', (SELECT COUNT(*) FROM assets a WHERE a.archived = 1) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'selfies', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.selfie = 1) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'screenRecordings', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.category = '录屏') ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'documents', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.category = '文档') ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'map', (SELECT COUNT(*) FROM assets a WHERE a.archived = 0 AND a.geo_lat IS NOT NULL AND a.geo_lon IS NOT NULL) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'kind:receipt', (SELECT COUNT(*) FROM asset_doc_kinds k JOIN assets a ON a.id = k.asset_id WHERE k.kind = 'receipt' AND a.archived = 0) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'kind:handwriting', (SELECT COUNT(*) FROM asset_doc_kinds k JOIN assets a ON a.id = k.asset_id WHERE k.kind = 'handwriting' AND a.archived = 0) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'kind:illustration', (SELECT COUNT(*) FROM asset_doc_kinds k JOIN assets a ON a.id = k.asset_id WHERE k.kind = 'illustration' AND a.archived = 0) ON CONFLICT(key) DO UPDATE SET n = excluded.n;
INSERT INTO asset_counts (key, n) SELECT 'kind:qrcode', (SELECT COUNT(*) FROM asset_doc_kinds k JOIN assets a ON a.id = k.asset_id WHERE k.kind = 'qrcode' AND a.archived = 0) ON CONFLICT(key) DO UPDATE SET n = excluded.n;

DROP TRIGGER IF EXISTS trg_asset_counts_ins;
CREATE TRIGGER trg_asset_counts_ins AFTER INSERT ON assets BEGIN
  UPDATE asset_counts SET n = n + 1 WHERE CASE key
      WHEN 'favorites' THEN NEW.archived = 0 AND NEW.favorite = 1
      WHEN 'videos' THEN NEW.archived = 0 AND NEW.kind = 'video'
      WHEN 'screenshots' THEN NEW.archived = 0 AND NEW.category = '截图'
      WHEN 'live' THEN NEW.archived = 0 AND NEW.kind = 'live'
      WHEN 'archive' THEN NEW.archived = 1
      WHEN 'selfies' THEN NEW.archived = 0 AND NEW.selfie = 1
      WHEN 'screenRecordings' THEN NEW.archived = 0 AND NEW.category = '录屏'
      WHEN 'documents' THEN NEW.archived = 0 AND NEW.category = '文档'
      WHEN 'map' THEN NEW.archived = 0 AND NEW.geo_lat IS NOT NULL AND NEW.geo_lon IS NOT NULL
      ELSE 0 END;
END;
DROP TRIGGER IF EXISTS trg_asset_counts_del;
CREATE TRIGGER trg_asset_counts_del AFTER DELETE ON assets BEGIN
  UPDATE asset_counts SET n = n - 1 WHERE CASE key
      WHEN 'favorites' THEN OLD.archived = 0 AND OLD.favorite = 1
      WHEN 'videos' THEN OLD.archived = 0 AND OLD.kind = 'video'
      WHEN 'screenshots' THEN OLD.archived = 0 AND OLD.category = '截图'
      WHEN 'live' THEN OLD.archived = 0 AND OLD.kind = 'live'
      WHEN 'archive' THEN OLD.archived = 1
      WHEN 'selfies' THEN OLD.archived = 0 AND OLD.selfie = 1
      WHEN 'screenRecordings' THEN OLD.archived = 0 AND OLD.category = '录屏'
      WHEN 'documents' THEN OLD.archived = 0 AND OLD.category = '文档'
      WHEN 'map' THEN OLD.archived = 0 AND OLD.geo_lat IS NOT NULL AND OLD.geo_lon IS NOT NULL
      ELSE 0 END;
END;
-- 删照片时文档子类会级联删掉,但那时照片已经不在,子类的触发器判断不了"未归档",所以在删照片之前减
DROP TRIGGER IF EXISTS trg_asset_counts_del_kinds;
CREATE TRIGGER trg_asset_counts_del_kinds BEFORE DELETE ON assets WHEN OLD.archived = 0 BEGIN
  UPDATE asset_counts SET n = n - 1 WHERE key IN (SELECT 'kind:' || kind FROM asset_doc_kinds WHERE asset_id = OLD.id AND kind != '');
END;
DROP TRIGGER IF EXISTS trg_asset_counts_upd;
CREATE TRIGGER trg_asset_counts_upd AFTER UPDATE OF archived, favorite, kind, category, meta, location ON assets
WHEN OLD.archived IS NOT NEW.archived OR OLD.favorite IS NOT NEW.favorite OR OLD.kind IS NOT NEW.kind OR OLD.category IS NOT NEW.category
  OR OLD.selfie IS NOT NEW.selfie OR OLD.geo_lat IS NOT NEW.geo_lat OR OLD.geo_lon IS NOT NEW.geo_lon BEGIN
  UPDATE asset_counts SET n = n + CASE key
      WHEN 'favorites' THEN (CASE WHEN NEW.archived = 0 AND NEW.favorite = 1 THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.favorite = 1 THEN 1 ELSE 0 END)
      WHEN 'videos' THEN (CASE WHEN NEW.archived = 0 AND NEW.kind = 'video' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.kind = 'video' THEN 1 ELSE 0 END)
      WHEN 'screenshots' THEN (CASE WHEN NEW.archived = 0 AND NEW.category = '截图' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.category = '截图' THEN 1 ELSE 0 END)
      WHEN 'live' THEN (CASE WHEN NEW.archived = 0 AND NEW.kind = 'live' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.kind = 'live' THEN 1 ELSE 0 END)
      WHEN 'archive' THEN (CASE WHEN NEW.archived = 1 THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 1 THEN 1 ELSE 0 END)
      WHEN 'selfies' THEN (CASE WHEN NEW.archived = 0 AND NEW.selfie = 1 THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.selfie = 1 THEN 1 ELSE 0 END)
      WHEN 'screenRecordings' THEN (CASE WHEN NEW.archived = 0 AND NEW.category = '录屏' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.category = '录屏' THEN 1 ELSE 0 END)
      WHEN 'documents' THEN (CASE WHEN NEW.archived = 0 AND NEW.category = '文档' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.category = '文档' THEN 1 ELSE 0 END)
      WHEN 'map' THEN (CASE WHEN NEW.archived = 0 AND NEW.geo_lat IS NOT NULL AND NEW.geo_lon IS NOT NULL THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.geo_lat IS NOT NULL AND OLD.geo_lon IS NOT NULL THEN 1 ELSE 0 END)
      ELSE 0 END
    WHERE CASE key
      WHEN 'favorites' THEN (CASE WHEN NEW.archived = 0 AND NEW.favorite = 1 THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.favorite = 1 THEN 1 ELSE 0 END)
      WHEN 'videos' THEN (CASE WHEN NEW.archived = 0 AND NEW.kind = 'video' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.kind = 'video' THEN 1 ELSE 0 END)
      WHEN 'screenshots' THEN (CASE WHEN NEW.archived = 0 AND NEW.category = '截图' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.category = '截图' THEN 1 ELSE 0 END)
      WHEN 'live' THEN (CASE WHEN NEW.archived = 0 AND NEW.kind = 'live' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.kind = 'live' THEN 1 ELSE 0 END)
      WHEN 'archive' THEN (CASE WHEN NEW.archived = 1 THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 1 THEN 1 ELSE 0 END)
      WHEN 'selfies' THEN (CASE WHEN NEW.archived = 0 AND NEW.selfie = 1 THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.selfie = 1 THEN 1 ELSE 0 END)
      WHEN 'screenRecordings' THEN (CASE WHEN NEW.archived = 0 AND NEW.category = '录屏' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.category = '录屏' THEN 1 ELSE 0 END)
      WHEN 'documents' THEN (CASE WHEN NEW.archived = 0 AND NEW.category = '文档' THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.category = '文档' THEN 1 ELSE 0 END)
      WHEN 'map' THEN (CASE WHEN NEW.archived = 0 AND NEW.geo_lat IS NOT NULL AND NEW.geo_lon IS NOT NULL THEN 1 ELSE 0 END) - (CASE WHEN OLD.archived = 0 AND OLD.geo_lat IS NOT NULL AND OLD.geo_lon IS NOT NULL THEN 1 ELSE 0 END)
      ELSE 0 END != 0;
  UPDATE asset_counts SET n = n + CASE WHEN NEW.archived = 0 THEN 1 ELSE -1 END
    WHERE OLD.archived != NEW.archived AND key IN (SELECT 'kind:' || kind FROM asset_doc_kinds WHERE asset_id = NEW.id AND kind != '');
END;
DROP TRIGGER IF EXISTS trg_asset_counts_kind_ins;
CREATE TRIGGER trg_asset_counts_kind_ins AFTER INSERT ON asset_doc_kinds WHEN NEW.kind != '' BEGIN
  INSERT INTO asset_counts (key, n) SELECT 'kind:' || NEW.kind, 1 WHERE EXISTS (SELECT 1 FROM assets WHERE id = NEW.asset_id AND archived = 0)
    ON CONFLICT(key) DO UPDATE SET n = n + 1;
END;
DROP TRIGGER IF EXISTS trg_asset_counts_kind_del;
CREATE TRIGGER trg_asset_counts_kind_del AFTER DELETE ON asset_doc_kinds WHEN OLD.kind != '' BEGIN
  UPDATE asset_counts SET n = n - 1 WHERE key = 'kind:' || OLD.kind AND EXISTS (SELECT 1 FROM assets WHERE id = OLD.asset_id AND archived = 0);
END;

-- 6) People 增量(6.9、12.1 第 5 条)
-- faces.seen = 0:还没分配过的新脸(写入分析结果时代码显式写 0;已有的脸默认 1,不用改写)
-- people.dirty:脸变了,下次 people 任务重新读他的脸算范例、封面、统计;photo_count / recent_days / stats_day 是统计结果
ALTER TABLE faces ADD COLUMN seen INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_faces_unseen ON faces (id) WHERE seen = 0;
ALTER TABLE people ADD COLUMN photo_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE people ADD COLUMN recent_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE people ADD COLUMN stats_day INTEGER NOT NULL DEFAULT 0;
ALTER TABLE people ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0;
UPDATE people SET dirty = 1, photo_count = (
  SELECT COUNT(DISTINCT f.asset_id) FROM faces f JOIN assets a ON a.id = f.asset_id AND a.archived = 0 WHERE f.person_id = people.id);

DROP TRIGGER IF EXISTS trg_people_dirty_face_upd;
CREATE TRIGGER trg_people_dirty_face_upd AFTER UPDATE OF person_id, src ON faces
WHEN OLD.person_id IS NOT NEW.person_id OR OLD.src IS NOT NEW.src BEGIN
  UPDATE people SET dirty = 1 WHERE dirty = 0 AND id IN (OLD.person_id, NEW.person_id);
END;
DROP TRIGGER IF EXISTS trg_people_dirty_face_ins;
CREATE TRIGGER trg_people_dirty_face_ins AFTER INSERT ON faces WHEN NEW.person_id IS NOT NULL BEGIN
  UPDATE people SET dirty = 1 WHERE dirty = 0 AND id = NEW.person_id;
END;
DROP TRIGGER IF EXISTS trg_people_dirty_face_del;
CREATE TRIGGER trg_people_dirty_face_del AFTER DELETE ON faces WHEN OLD.person_id IS NOT NULL BEGIN
  UPDATE people SET dirty = 1 WHERE dirty = 0 AND id = OLD.person_id;
END;
-- 照片归档 / 改大类:里面的人要重算统计;改成截图 / 文档 / 录屏的,自动归属的脸放掉(原来每次 people 任务扫一遍)
DROP TRIGGER IF EXISTS trg_people_dirty_asset;
CREATE TRIGGER trg_people_dirty_asset AFTER UPDATE OF archived, category ON assets
WHEN OLD.archived IS NOT NEW.archived OR OLD.category IS NOT NEW.category BEGIN
  UPDATE faces SET person_id = NULL, suggest_id = NULL
    WHERE asset_id = NEW.id AND src = 'auto' AND (person_id IS NOT NULL OR suggest_id IS NOT NULL) AND NEW.category IN ('截图', '文档', '录屏');
  UPDATE people SET dirty = 1 WHERE dirty = 0 AND id IN (SELECT person_id FROM faces WHERE asset_id = NEW.id AND person_id IS NOT NULL);
END;
