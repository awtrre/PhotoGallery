-- 本地照片库(前端 lib/photoStore)也算 Featured / Recent Days、Pinned:
-- - 每张照片再带上派生结果(参不参与精选、照片分、借来的地点):变了算这张照片变了(bump assets.rev,和 0057 一样)
-- - 固定的集合(pins)随 sync_lists 整份重发(见 0061)
-- 只建触发器,不改已有数据(前端换了同步字段的版本,自动重新取一遍所有照片)

DROP TRIGGER IF EXISTS trg_sync_derived_ins;
CREATE TRIGGER trg_sync_derived_ins AFTER INSERT ON asset_derived BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_derived_upd;
CREATE TRIGGER trg_sync_derived_upd AFTER UPDATE OF eligible, is_rep, photo_score, place_inferred ON asset_derived
WHEN OLD.eligible IS NOT NEW.eligible OR OLD.is_rep IS NOT NEW.is_rep OR OLD.photo_score IS NOT NEW.photo_score OR OLD.place_inferred IS NOT NEW.place_inferred
BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_derived_del;
CREATE TRIGGER trg_sync_derived_del AFTER DELETE ON asset_derived BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = OLD.asset_id;
END;

DROP TRIGGER IF EXISTS trg_lists_pin_ins;
CREATE TRIGGER trg_lists_pin_ins AFTER INSERT ON pins BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_pin_upd;
CREATE TRIGGER trg_lists_pin_upd AFTER UPDATE OF position, cover_id ON pins WHEN OLD.position IS NOT NEW.position OR OLD.cover_id IS NOT NEW.cover_id
BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_pin_del;
CREATE TRIGGER trg_lists_pin_del AFTER DELETE ON pins BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
