-- 0006:大类 + 标签表精简
--
-- 1) assets.category:大类。AI 可选 人物/宠物/风景/城市/美食/活动/文档/物品/其他;
--    iPhone 屏幕截图由规则写成"截图"(不经过 AI)。NULL = 还没分类。
-- 2) 标签合并成一张表 asset_tags(asset_id, tag),去掉 tags 字典表和 source 列。
--
-- ⚠ 这个迁移会清空全部现有标签(包括手动标签),之后由每日定时任务(或 POST /api/admin/retag)
--   重新分类并打标签,每天处理 CONFIG.AI_DAILY_LIMIT 张,从最新的照片开始。
-- ⚠ 执行后立刻部署新代码:旧代码还在查 tags 表,会报错。

ALTER TABLE assets ADD COLUMN category TEXT;

DROP INDEX IF EXISTS idx_asset_tags_tag;
DROP TABLE asset_tags;
DROP TABLE tags;

CREATE TABLE asset_tags (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (asset_id, tag)
);

-- 按标签找照片、标签列表和计数、前缀搜索
CREATE INDEX idx_asset_tags_tag ON asset_tags (tag);
-- 按大类筛选、统计各大类数量
CREATE INDEX idx_assets_category ON assets (category);

-- 旧的打标签任务和失败记录作废;还没分类的照片会在下次投递时自动重新登记任务
DELETE FROM tasks WHERE type = 'tag';
DELETE FROM failed_jobs WHERE type = 'tag';
