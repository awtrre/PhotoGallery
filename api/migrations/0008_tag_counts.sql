-- 标签计数表:/api/tags 直接读这张表,不再每次 JOIN 全部 asset_tags 现算(原来每次约 2 万行读取)
-- active = 未归档照片里有这个标签的数量,total = 含已归档。由下面三个触发器自动维护,代码不用管

CREATE TABLE IF NOT EXISTS tag_counts (
  tag TEXT PRIMARY KEY,
  active INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0
);

-- 用现有数据初始化
DELETE FROM tag_counts;
INSERT INTO tag_counts (tag, active, total)
SELECT at.tag, SUM(CASE WHEN a.archived = 0 THEN 1 ELSE 0 END), COUNT(*)
FROM asset_tags at JOIN assets a ON a.id = at.asset_id
WHERE at.tag != ''
GROUP BY at.tag;

-- 给照片加标签(空串是占位,不计数)
DROP TRIGGER IF EXISTS trg_tag_counts_ins;
CREATE TRIGGER trg_tag_counts_ins AFTER INSERT ON asset_tags WHEN NEW.tag != ''
BEGIN
  INSERT INTO tag_counts (tag, active, total)
  SELECT NEW.tag, 1 - archived, 1 FROM assets WHERE id = NEW.asset_id
  ON CONFLICT (tag) DO UPDATE SET active = active + excluded.active, total = total + 1;
END;

-- 去掉标签;数量归零的行一并删掉
DROP TRIGGER IF EXISTS trg_tag_counts_del;
CREATE TRIGGER trg_tag_counts_del AFTER DELETE ON asset_tags WHEN OLD.tag != ''
BEGIN
  UPDATE tag_counts
  SET total = total - 1, active = active - COALESCE((SELECT 1 - archived FROM assets WHERE id = OLD.asset_id), 0)
  WHERE tag = OLD.tag;
  DELETE FROM tag_counts WHERE tag = OLD.tag AND total <= 0;
END;

-- 归档 / 取消归档:这张照片的每个标签,未归档数量相应增减
DROP TRIGGER IF EXISTS trg_tag_counts_arch;
CREATE TRIGGER trg_tag_counts_arch AFTER UPDATE OF archived ON assets WHEN OLD.archived != NEW.archived
BEGIN
  UPDATE tag_counts SET active = active + (OLD.archived - NEW.archived)
  WHERE tag IN (SELECT tag FROM asset_tags WHERE asset_id = NEW.id AND tag != '');
END;

-- 万一数字对不上(比如手动改过库),把上面「用现有数据初始化」那两条语句重新跑一遍即可
