-- 上传前判断这个 R2 key 是否已经入库:WHERE key_original = ? OR key_video = ?,两列各一个索引,SQLite 走 OR 多索引查找,不再全表扫描
CREATE INDEX IF NOT EXISTS idx_assets_key_original ON assets (key_original);
CREATE INDEX IF NOT EXISTS idx_assets_key_video ON assets (key_video);
