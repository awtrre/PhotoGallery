-- 「不在任何手动相册集里」筛选(notInAlbum=1)用:按 asset_id 找它所在的相册,再看相册的 source。
-- 带上 album_id,查关联表时不用回表;主键 (album_id, asset_id) 以 album_id 开头,按 asset_id 查用不上。
-- 如果之前已经建过只有 asset_id 的旧版本,先 DROP INDEX IF EXISTS idx_album_assets_asset; 再执行
CREATE INDEX IF NOT EXISTS idx_album_assets_asset ON album_assets (asset_id, album_id);
