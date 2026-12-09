-- 地点里的 area(所在的校园 / 公园 / 商场 / 小区)也能搜:和 0009 的其他地点字段一样,按 NOCASE 建表达式索引,前缀搜索走索引范围查询
CREATE INDEX IF NOT EXISTS idx_assets_area_nc ON assets (json_extract(location, '$.area') COLLATE NOCASE);
