-- 0045:收藏回忆、换回忆封面。只加列,不改已有数据。
-- favorite = 1:收藏的回忆一直留在 Collections 里(不受 30 天限制),重算时内容不再变。
-- cover_user = 1:封面是你换的;重算时只要这张还在回忆里就保留。
ALTER TABLE memories ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN cover_user INTEGER NOT NULL DEFAULT 0;
