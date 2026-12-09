-- 0015:Collections 页的 Pinned(固定的集合)
--
-- pins:固定在 Collections 页 Pinned 栏里的集合,按 position 从小到大排。id 是集合的键:
--   favorites / videos / screenshots / live / archive / albums = 固定入口(按条件现算的智能集合)
--   album:<相册集 ID>                                           = 某个相册集(相册集删掉时一起删)
-- 存在 D1 里而不是浏览器本地:手机和电脑看到的 Pinned 一样。默认固定 Favorites、Videos、Screenshots、Archive
CREATE TABLE IF NOT EXISTS pins (
  id TEXT PRIMARY KEY,
  position INTEGER NOT NULL
);
INSERT OR IGNORE INTO pins (id, position) VALUES ('favorites', 0), ('videos', 1), ('screenshots', 2), ('archive', 3);
