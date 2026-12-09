-- /api/categories 各大类张数(原来每次 GROUP BY 扫一遍全库):按 (大类, 是否归档) 记数,触发器维护,读的时候只读几十行
CREATE TABLE IF NOT EXISTS category_counts (
  category TEXT NOT NULL,
  archived INTEGER NOT NULL,
  n        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (category, archived)
);
DELETE FROM category_counts;
INSERT INTO category_counts (category, archived, n) SELECT category, archived, COUNT(*) FROM assets WHERE category IS NOT NULL GROUP BY category, archived;

-- 加一张 / 减一张:先保证有这一行,再改数
DROP TRIGGER IF EXISTS trg_category_counts_ins;
CREATE TRIGGER trg_category_counts_ins AFTER INSERT ON assets WHEN NEW.category IS NOT NULL BEGIN
  INSERT OR IGNORE INTO category_counts (category, archived, n) VALUES (NEW.category, NEW.archived, 0);
  UPDATE category_counts SET n = n + 1 WHERE category = NEW.category AND archived = NEW.archived;
END;
DROP TRIGGER IF EXISTS trg_category_counts_del;
CREATE TRIGGER trg_category_counts_del AFTER DELETE ON assets WHEN OLD.category IS NOT NULL BEGIN
  UPDATE category_counts SET n = n - 1 WHERE category = OLD.category AND archived = OLD.archived;
END;
DROP TRIGGER IF EXISTS trg_category_counts_upd;
CREATE TRIGGER trg_category_counts_upd AFTER UPDATE OF category, archived ON assets
WHEN OLD.category IS NOT NEW.category OR OLD.archived IS NOT NEW.archived BEGIN
  UPDATE category_counts SET n = n - 1 WHERE OLD.category IS NOT NULL AND category = OLD.category AND archived = OLD.archived;
  INSERT OR IGNORE INTO category_counts (category, archived, n) SELECT NEW.category, NEW.archived, 0 WHERE NEW.category IS NOT NULL;
  UPDATE category_counts SET n = n + 1 WHERE NEW.category IS NOT NULL AND category = NEW.category AND archived = NEW.archived;
END;
