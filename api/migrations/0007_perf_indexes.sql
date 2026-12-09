-- 减少 D1 读取行数

-- 从旧到新(order=asc)翻页用:idx_feed 只覆盖从新到旧,反向扫描会把 id 也反过来,对不上排序,只能全表排序
CREATE INDEX IF NOT EXISTS idx_feed_asc ON assets (archived, taken_at ASC, id ASC);

-- 标签统计和前缀搜索用:带上 asset_id 后,只读索引就能 JOIN,不用回表取 asset_id
DROP INDEX IF EXISTS idx_asset_tags_tag;
CREATE INDEX idx_asset_tags_tag ON asset_tags (tag, asset_id);
