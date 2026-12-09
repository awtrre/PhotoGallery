-- 待办任务表:有记录 = 还没做完,做完就删。
-- 合并原 relocations 和 assets.ai_status;以后新的定时任务(如 geocode)只需要新增一个 type。
CREATE TABLE tasks (
  type       TEXT NOT NULL,   -- relocate(归位) / tag(AI 打标签) / 以后的 geocode 等
  target     TEXT NOT NULL,   -- relocate: 原路径;其他: 资产 ID
  payload    TEXT,            -- relocate: 新路径;其他按需
  created_at INTEGER NOT NULL,
  PRIMARY KEY (type, target)
);

-- 迁移旧数据:进行中的归位、还没打标签的照片(done / manual 不需要记录)
INSERT INTO tasks (type, target, payload, created_at)
  SELECT 'relocate', src, dest, created_at FROM relocations;
INSERT INTO tasks (type, target, payload, created_at)
  SELECT 'tag', id, NULL, created_at FROM assets WHERE ai_status = 'pending';

DROP TABLE relocations;
ALTER TABLE assets DROP COLUMN ai_status;

-- 照片地点,JSON: {"country":"中国","province":"广东省","place":"深圳市"};NULL 表示没有地点
ALTER TABLE assets ADD COLUMN location TEXT;

-- 相册来源:manual 手动创建 / auto 自动生成
ALTER TABLE albums ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
