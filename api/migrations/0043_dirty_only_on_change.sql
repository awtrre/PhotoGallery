-- 只在真正影响照片分时标脏(派生写入优化):
-- 1) 脸换人:派生计算只读关键人物(is_key = 1)的脸,两边都不是关键人物就不标。一个人变成 / 不再是关键人物时,早上 settlePeople 按 score_sig 把他的天都标脏,不会漏
-- 2) 照片字段、分析结果:UPDATE OF 只要 SET 了这些列就触发,值没变也触发(入库、搬家重跑写回同样的值);改成真的变了才标
DROP TRIGGER IF EXISTS trg_derive_face_person;
CREATE TRIGGER trg_derive_face_person AFTER UPDATE OF person_id ON faces
WHEN COALESCE(OLD.person_id, -1) != COALESCE(NEW.person_id, -1)
  AND EXISTS (SELECT 1 FROM people WHERE id IN (OLD.person_id, NEW.person_id) AND is_key = 1) BEGIN
  INSERT INTO derive_dirty (day, marked_at)
    SELECT (a.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets a WHERE a.id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
DROP TRIGGER IF EXISTS trg_derive_asset_upd;
CREATE TRIGGER trg_derive_asset_upd AFTER UPDATE OF taken_at, time_src, category, archived, favorite, location, caption, meta, width, height ON assets
WHEN OLD.taken_at IS NOT NEW.taken_at OR OLD.time_src IS NOT NEW.time_src OR OLD.category IS NOT NEW.category OR OLD.archived IS NOT NEW.archived
  OR OLD.favorite IS NOT NEW.favorite OR OLD.location IS NOT NEW.location OR OLD.caption IS NOT NEW.caption OR OLD.meta IS NOT NEW.meta
  OR OLD.width IS NOT NEW.width OR OLD.height IS NOT NEW.height BEGIN
  INSERT INTO derive_dirty (day, marked_at) VALUES ((OLD.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
  INSERT INTO derive_dirty (day, marked_at) VALUES ((NEW.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
DROP TRIGGER IF EXISTS trg_derive_analysis_upd;
CREATE TRIGGER trg_derive_analysis_upd AFTER UPDATE ON asset_analysis
WHEN OLD.clip_model IS NOT NEW.clip_model OR OLD.clip IS NOT NEW.clip OR OLD.aes IS NOT NEW.aes OR OLD.utility IS NOT NEW.utility
  OR OLD.face_model IS NOT NEW.face_model OR OLD.sharp IS NOT NEW.sharp OR OLD.bright IS NOT NEW.bright OR OLD.dark_frac IS NOT NEW.dark_frac
  OR OLD.over_frac IS NOT NEW.over_frac OR OLD.face_count IS NOT NEW.face_count BEGIN
  INSERT INTO derive_dirty (day, marked_at) SELECT (taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets WHERE id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
