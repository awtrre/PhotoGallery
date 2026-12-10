-- 本地照片库(前端 lib/photoStore)连搜索、最近查看、地图、地点也在本地算:每张照片再带上标签、最后查看的时间、坐标。
-- 这些变了也算这张照片变了(bump assets.rev,和 0057 一样)。只建触发器,不改已有数据(前端换了本地库的版本,自动重新全量同步一次)

-- 照片本身:比 0057 多看坐标(geo_lat、geo_lon);selfie 0057 写在了条件里、却没在监听的列里,单独改它不触发,这里补上
DROP TRIGGER IF EXISTS trg_sync_asset_upd;
CREATE TRIGGER trg_sync_asset_upd AFTER UPDATE OF kind, key_original, key_video, taken_at, width, height, duration_ms, still_ms, favorite, archived, category, location, flagged_at, meta, selfie, geo_lat, geo_lon ON assets
WHEN OLD.kind IS NOT NEW.kind OR OLD.key_original IS NOT NEW.key_original OR OLD.key_video IS NOT NEW.key_video OR OLD.taken_at IS NOT NEW.taken_at
  OR OLD.width IS NOT NEW.width OR OLD.height IS NOT NEW.height OR OLD.duration_ms IS NOT NEW.duration_ms OR OLD.still_ms IS NOT NEW.still_ms
  OR OLD.favorite IS NOT NEW.favorite OR OLD.archived IS NOT NEW.archived OR OLD.category IS NOT NEW.category OR OLD.location IS NOT NEW.location
  OR OLD.flagged_at IS NOT NEW.flagged_at OR OLD.selfie IS NOT NEW.selfie OR OLD.geo_lat IS NOT NEW.geo_lat OR OLD.geo_lon IS NOT NEW.geo_lon
BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.id;
END;

-- 标签(空字符串是"已处理、没有标签"的占位,不算)
DROP TRIGGER IF EXISTS trg_sync_tag_ins;
CREATE TRIGGER trg_sync_tag_ins AFTER INSERT ON asset_tags WHEN NEW.tag != '' BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_tag_del;
CREATE TRIGGER trg_sync_tag_del AFTER DELETE ON asset_tags WHEN OLD.tag != '' BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = OLD.asset_id;
END;

-- 最后查看的时间(Recently Viewed)
DROP TRIGGER IF EXISTS trg_sync_usage_ins;
CREATE TRIGGER trg_sync_usage_ins AFTER INSERT ON asset_usage WHEN NEW.viewed_at IS NOT NULL BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
DROP TRIGGER IF EXISTS trg_sync_usage_upd;
CREATE TRIGGER trg_sync_usage_upd AFTER UPDATE OF viewed_at ON asset_usage WHEN OLD.viewed_at IS NOT NEW.viewed_at BEGIN
  UPDATE sync_seq SET seq = seq + 1 WHERE id = 1;
  UPDATE assets SET rev = (SELECT seq FROM sync_seq WHERE id = 1) WHERE id = NEW.asset_id;
END;
