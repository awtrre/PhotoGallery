-- 本地照片库(前端 lib/photoStore)也存相册、人物、旅行、回忆的列表和搜索页的最近搜索:
-- 列表里显示的东西(名字、封面、张数、隐藏 / 收藏……)变了,sync_lists.seq 加一;前端同步时带上自己的,不一样才整份重发(都很小)
-- 最近搜索以前只在浏览器里(localStorage),换设备就没了:存进 search_recents,多台设备一样
-- 只建表和触发器,不改已有数据

CREATE TABLE IF NOT EXISTS sync_lists (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL);
INSERT OR IGNORE INTO sync_lists (id, seq) VALUES (1, 1);

-- 最近搜索:q = 关键词,thumb = 封面缩略图地址,at = 最后搜的时间(只留最新的几条,见 /api/search/recents)
CREATE TABLE IF NOT EXISTS search_recents (q TEXT PRIMARY KEY, thumb TEXT NOT NULL, at INTEGER NOT NULL);

DROP TRIGGER IF EXISTS trg_lists_recent_ins;
CREATE TRIGGER trg_lists_recent_ins AFTER INSERT ON search_recents BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_recent_upd;
CREATE TRIGGER trg_lists_recent_upd AFTER UPDATE ON search_recents BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_recent_del;
CREATE TRIGGER trg_lists_recent_del AFTER DELETE ON search_recents BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;

-- 相册
DROP TRIGGER IF EXISTS trg_lists_album_ins;
CREATE TRIGGER trg_lists_album_ins AFTER INSERT ON albums BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_album_upd;
CREATE TRIGGER trg_lists_album_upd AFTER UPDATE OF name, cover_asset_id, created_at, updated_at ON albums
WHEN OLD.name IS NOT NEW.name OR OLD.cover_asset_id IS NOT NEW.cover_asset_id OR OLD.created_at IS NOT NEW.created_at OR OLD.updated_at IS NOT NEW.updated_at
BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_album_del;
CREATE TRIGGER trg_lists_album_del AFTER DELETE ON albums BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;

-- 人物:只看显示用到的列(分析时常改的其它列不算)
DROP TRIGGER IF EXISTS trg_lists_person_ins;
CREATE TRIGGER trg_lists_person_ins AFTER INSERT ON people BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_person_upd;
CREATE TRIGGER trg_lists_person_upd AFTER UPDATE OF name, is_me, visibility, rank, group_count, own_days, exemplars, cover_user, cover_face_id, photo_count, kind ON people
WHEN OLD.name IS NOT NEW.name OR OLD.is_me IS NOT NEW.is_me OR OLD.visibility IS NOT NEW.visibility OR OLD.rank IS NOT NEW.rank
  OR OLD.group_count IS NOT NEW.group_count OR OLD.own_days IS NOT NEW.own_days OR OLD.exemplars IS NOT NEW.exemplars
  OR OLD.cover_user IS NOT NEW.cover_user OR OLD.cover_face_id IS NOT NEW.cover_face_id OR OLD.photo_count IS NOT NEW.photo_count OR OLD.kind IS NOT NEW.kind
BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_person_del;
CREATE TRIGGER trg_lists_person_del AFTER DELETE ON people BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
-- 手动确认过的脸会让没过门槛的人也显示出来
DROP TRIGGER IF EXISTS trg_lists_face_user;
CREATE TRIGGER trg_lists_face_user AFTER UPDATE OF src ON faces WHEN (OLD.src = 'user') IS NOT (NEW.src = 'user')
BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;

-- 旅行
DROP TRIGGER IF EXISTS trg_lists_trip_ins;
CREATE TRIGGER trg_lists_trip_ins AFTER INSERT ON trips BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_trip_upd;
CREATE TRIGGER trg_lists_trip_upd AFTER UPDATE OF start_day, end_day, status, title, photo_count, cover_id, ongoing ON trips
WHEN OLD.start_day IS NOT NEW.start_day OR OLD.end_day IS NOT NEW.end_day OR OLD.status IS NOT NEW.status OR OLD.title IS NOT NEW.title
  OR OLD.photo_count IS NOT NEW.photo_count OR OLD.cover_id IS NOT NEW.cover_id OR OLD.ongoing IS NOT NEW.ongoing
BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_trip_del;
CREATE TRIGGER trg_lists_trip_del AFTER DELETE ON trips BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;

-- 回忆(到期下架前端按时间自己算,不靠这里)
DROP TRIGGER IF EXISTS trg_lists_memory_ins;
CREATE TRIGGER trg_lists_memory_ins AFTER INSERT ON memories BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_memory_upd;
CREATE TRIGGER trg_lists_memory_upd AFTER UPDATE OF type, title, subtitle, start_day, end_day, favorite, status, shown_at, unpinned_at, cover_id ON memories
WHEN OLD.type IS NOT NEW.type OR OLD.title IS NOT NEW.title OR OLD.subtitle IS NOT NEW.subtitle OR OLD.start_day IS NOT NEW.start_day
  OR OLD.end_day IS NOT NEW.end_day OR OLD.favorite IS NOT NEW.favorite OR OLD.status IS NOT NEW.status OR OLD.shown_at IS NOT NEW.shown_at
  OR OLD.unpinned_at IS NOT NEW.unpinned_at OR OLD.cover_id IS NOT NEW.cover_id
BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
DROP TRIGGER IF EXISTS trg_lists_memory_del;
CREATE TRIGGER trg_lists_memory_del AFTER DELETE ON memories BEGIN UPDATE sync_lists SET seq = seq + 1 WHERE id = 1; END;
