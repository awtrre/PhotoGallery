-- 减少 D1 读取行数:按类型 / 收藏 / 分类筛选的时间线(Live Photos、Videos、Favorites、Screenshots,Pinned 里的智能集合和封面)
-- 原来只能走 idx_feed(archived, taken_at),一行行往下扫、把不符合的丢掉:Live Photos 一页 200 张要读三千多行。
-- 带上筛选的那一列后直接定位到符合条件的,读多少行就是取多少张(加上 OFFSET 跳过的)
CREATE INDEX IF NOT EXISTS idx_feed_kind ON assets (archived, kind, taken_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_feed_favorite ON assets (archived, favorite, taken_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_feed_category ON assets (archived, category, taken_at DESC, id);
