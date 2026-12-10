-- 本地照片库(前端 lib/photoStore)也能算人物、精选、旅行、回忆里的照片:
-- - 照片上有哪几个人(faces.person_id)、什么时候进的精选(featured):变了算这张照片变了(bump assets.rev,和 0057 一样)
-- - 旅行移出的照片(trips.excluded)、回忆选的 / 移出的照片(memories.asset_ids、excluded):数据小,变了就整份重发;
--   sync_groups.seq 是它们的版本号,前端带上自己的,不一样才发
-- 只建表和触发器,不改已有数据(前端换了本地库的版本,自动重新全量同步一次)

CREATE TABLE IF NOT EXISTS sync_groups (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL);
INSERT OR IGNORE INTO sync_groups (id, seq) VALUES (1, 1);

-- 人脸归属
DROP TRIGGER IF EXISTS trg_sync_face_ins;
CREATE TRIGGER trg_sync_face_ins AFTER INSERT ON faces WHEN NEW.person_id IS NOT NULL BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_face_upd;
CREATE TRIGGER trg_sync_face_upd AFTER UPDATE OF person_id ON faces WHEN OLD.person_id IS NOT NEW.person_id BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_face_del;
CREATE TRIGGER trg_sync_face_del AFTER DELETE ON faces WHEN OLD.person_id IS NOT NULL BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = OLD.asset_id;
END;

-- 精选
DROP TRIGGER IF EXISTS trg_sync_featured_ins;
CREATE TRIGGER trg_sync_featured_ins AFTER INSERT ON featured BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_featured_upd;
CREATE TRIGGER trg_sync_featured_upd AFTER UPDATE OF added_at, removed ON featured
WHEN OLD.added_at IS NOT NEW.added_at OR OLD.removed IS NOT NEW.removed BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_featured_del;
CREATE TRIGGER trg_sync_featured_del AFTER DELETE ON featured BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = OLD.asset_id;
END;

-- 旅行、回忆
DROP TRIGGER IF EXISTS trg_sync_trip_ins;
CREATE TRIGGER trg_sync_trip_ins AFTER INSERT ON trips BEGIN
  UPDATE sync_groups SET seq = seq + 1 WHERE id = 1;
END;
DROP TRIGGER IF EXISTS trg_sync_trip_upd;
CREATE TRIGGER trg_sync_trip_upd AFTER UPDATE OF excluded ON trips WHEN OLD.excluded IS NOT NEW.excluded BEGIN
  UPDATE sync_groups SET seq = seq + 1 WHERE id = 1;
END;
DROP TRIGGER IF EXISTS trg_sync_trip_del;
CREATE TRIGGER trg_sync_trip_del AFTER DELETE ON trips BEGIN
  UPDATE sync_groups SET seq = seq + 1 WHERE id = 1;
END;
DROP TRIGGER IF EXISTS trg_sync_memory_ins;
CREATE TRIGGER trg_sync_memory_ins AFTER INSERT ON memories BEGIN
  UPDATE sync_groups SET seq = seq + 1 WHERE id = 1;
END;
DROP TRIGGER IF EXISTS trg_sync_memory_upd;
CREATE TRIGGER trg_sync_memory_upd AFTER UPDATE OF asset_ids, excluded ON memories
WHEN OLD.asset_ids IS NOT NEW.asset_ids OR OLD.excluded IS NOT NEW.excluded BEGIN
  UPDATE sync_groups SET seq = seq + 1 WHERE id = 1;
END;
DROP TRIGGER IF EXISTS trg_sync_memory_del;
CREATE TRIGGER trg_sync_memory_del AFTER DELETE ON memories BEGIN
  UPDATE sync_groups SET seq = seq + 1 WHERE id = 1;
END;
