-- 前缀搜索用的索引(配合 index.ts 里「各字段范围查询 + UNION」的写法)
-- 全部是 COLLATE NOCASE:搜索不区分大小写,和原来的 LIKE 一致。查询里的表达式必须和这里完全一样才会命中

CREATE INDEX IF NOT EXISTS idx_asset_tags_tag_nc ON asset_tags (tag COLLATE NOCASE, asset_id);
CREATE INDEX IF NOT EXISTS idx_assets_category_nc ON assets (category COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_assets_country_nc ON assets (json_extract(location, '$.country') COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_assets_province_nc ON assets (json_extract(location, '$.province') COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_assets_place_nc ON assets (json_extract(location, '$.place') COLLATE NOCASE);
