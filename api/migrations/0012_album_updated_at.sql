-- 0012:相册集的修改时间
--
-- albums.updated_at:相册集的"最后修改时间"(毫秒)。新建、改名、实际加进照片、移出照片、换封面、
-- 清理掉里面的照片时更新。相册集页的 Sort by Date Modified 按它排序。已有的相册集先用创建时间补上。
--
-- (照片的入库时间就是 assets.created_at,这一列本来就有,入库时由代码写成当时的时间,所以这里不用动。)
ALTER TABLE albums ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
UPDATE albums SET updated_at = created_at;
