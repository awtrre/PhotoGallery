-- 固定的回忆取消固定后不马上消失(README「算法」):记下取消固定的时间,从这时起再在 Memories 里留 30 天(和刚上架一样)
ALTER TABLE memories ADD COLUMN unpinned_at INTEGER;
