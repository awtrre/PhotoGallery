-- assets.flagged_at:收藏 / 归档的时间(毫秒)。Favorites / Archive 的「Sort by Recently Added」按它排,最近收藏 / 归档的在前。
-- 收藏和归档互斥,共用一列;由 /api/assets/favorite、/api/assets/archive 在照片从没收藏(归档)变成收藏(归档)时写入。
-- 这一列加上之前就收藏 / 归档的照片没有记录(NULL),排在最后、按拍摄时间从新到旧。
ALTER TABLE assets ADD COLUMN flagged_at INTEGER;
-- Favorites(archived = 0, favorite = 1)/ Archive(archived = 1)按加入先后翻页:直接按索引顺序读,不用每页把整个集合排一遍
CREATE INDEX IF NOT EXISTS idx_assets_flagged ON assets (archived, favorite, flagged_at DESC, taken_at DESC, id);
