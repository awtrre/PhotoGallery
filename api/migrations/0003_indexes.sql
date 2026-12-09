-- 标签筛选、标签列表、清理无用标签时用:按标签找照片
CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags (tag_id);
