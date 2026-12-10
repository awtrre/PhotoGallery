-- 本地照片库(前端 lib/photoStore)的增量同步:照片资料一变就给它一个新的序号(rev),前端只取"序号比我上次大的"。
-- - sync_seq:全局递增的序号(只有一行)
-- - assets.rev:这张照片最后一次变化时的序号;以前的照片都是 0(第一次全量同步按 (rev, id) 翻页,照样能取到)
-- - sync_deleted:删掉的照片(id + 删时的序号),前端据此从本地库里拿掉
-- 会影响列表的字段才算变化(说明、标签、分析结果这些不在本地库里的不算);相册成员、文档子类变了也算这张照片变了

CREATE TABLE IF NOT EXISTS sync_seq (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL);
INSERT OR IGNORE INTO sync_seq (id, seq) VALUES (1, 0);

ALTER TABLE assets ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_assets_rev ON assets (rev, id);

CREATE TABLE IF NOT EXISTS sync_deleted (id TEXT PRIMARY KEY, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_sync_deleted_seq ON sync_deleted (seq);

DROP TRIGGER IF EXISTS trg_sync_asset_ins;
CREATE TRIGGER trg_sync_asset_ins AFTER INSERT ON assets BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.id;
  DELETE FROM sync_deleted WHERE id = NEW.id;
END;

-- UPDATE OF 不含 rev:改 rev 本身不会再触发
DROP TRIGGER IF EXISTS trg_sync_asset_upd;
CREATE TRIGGER trg_sync_asset_upd AFTER UPDATE OF kind, key_original, key_video, taken_at, width, height, duration_ms, still_ms, favorite, archived, category, location, flagged_at, meta ON assets
WHEN OLD.kind IS NOT NEW.kind OR OLD.key_original IS NOT NEW.key_original OR OLD.key_video IS NOT NEW.key_video OR OLD.taken_at IS NOT NEW.taken_at
  OR OLD.width IS NOT NEW.width OR OLD.height IS NOT NEW.height OR OLD.duration_ms IS NOT NEW.duration_ms OR OLD.still_ms IS NOT NEW.still_ms
  OR OLD.favorite IS NOT NEW.favorite OR OLD.archived IS NOT NEW.archived OR OLD.category IS NOT NEW.category OR OLD.location IS NOT NEW.location
  OR OLD.flagged_at IS NOT NEW.flagged_at OR OLD.selfie IS NOT NEW.selfie
BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.id;
END;

DROP TRIGGER IF EXISTS trg_sync_asset_del;
CREATE TRIGGER trg_sync_asset_del AFTER DELETE ON assets BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  INSERT OR REPLACE INTO sync_deleted (id, seq) VALUES (OLD.id, (SELECT seq FROM sync_seq WHERE id = 1));
END;

-- 相册成员、文档子类:算这张照片变了
DROP TRIGGER IF EXISTS trg_sync_album_ins;
CREATE TRIGGER trg_sync_album_ins AFTER INSERT ON album_assets BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_album_del;
CREATE TRIGGER trg_sync_album_del AFTER DELETE ON album_assets BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = OLD.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_dockind_ins;
CREATE TRIGGER trg_sync_dockind_ins AFTER INSERT ON asset_doc_kinds BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_dockind_del;
CREATE TRIGGER trg_sync_dockind_del AFTER DELETE ON asset_doc_kinds BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = OLD.asset_id;
END;
