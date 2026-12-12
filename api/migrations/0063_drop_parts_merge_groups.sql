-- 精简:
-- - asset_derived.parts(照片分各项明细)原来给权重自动校准用,校准在 0049 去掉了,之后只写不读:删掉
-- - 旅行移出的照片、回忆的照片(0058 的 sync_groups)和相册、人物等列表(0061 的 sync_lists)一样是"数据小、变了整份重发":
--   并成一个版本号(sync_lists),旅行 / 回忆清单随列表一起发,sync_groups 删掉
-- 不改照片数据

ALTER TABLE asset_derived DROP COLUMN parts;

-- 旅行、回忆的新增 / 删除 0061 的列表触发器已经管了;这里只把清单变化改成列表版本加一
DROP TRIGGER IF EXISTS trg_sync_trip_ins;
DROP TRIGGER IF EXISTS trg_sync_trip_del;
DROP TRIGGER IF EXISTS trg_sync_memory_ins;
DROP TRIGGER IF EXISTS trg_sync_memory_del;
DROP TRIGGER IF EXISTS trg_sync_trip_upd;
CREATE TRIGGER trg_sync_trip_upd AFTER UPDATE OF excluded ON trips WHEN OLD.excluded IS NOT NEW.excluded BEGIN
  UPDATE sync_lists SET seq = seq + 1 WHERE id = 1;
END;
DROP TRIGGER IF EXISTS trg_sync_memory_upd;
CREATE TRIGGER trg_sync_memory_upd AFTER UPDATE OF asset_ids, excluded ON memories
WHEN OLD.asset_ids IS NOT NEW.asset_ids OR OLD.excluded IS NOT NEW.excluded BEGIN
  UPDATE sync_lists SET seq = seq + 1 WHERE id = 1;
END;
DROP TABLE IF EXISTS sync_groups;
