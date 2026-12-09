-- 0039:People(README「算法」)。只加列、加表、加触发器,不改已有数据。
-- faces.suggest_id:和某人相似度 0.30~0.40 的脸,确认队列问"这是 X 吗?"
-- people.own_days:出现的天里有几天来自自己拍的照片(6.4 第 4 步的显示门槛)
-- people.is_key:排名前 10 的关键人物(不含"我"),照片分的人物项只看它们(5.5)
-- people.cover_user:封面是你选的,自动流程不再换
-- person_pairs:两个人像同一个人(≥ 0.30),确认队列问"是同一个人吗?";answer = 'no' 后不再问
ALTER TABLE faces ADD COLUMN suggest_id INTEGER;
ALTER TABLE people ADD COLUMN own_days INTEGER NOT NULL DEFAULT 0;
ALTER TABLE people ADD COLUMN is_key INTEGER NOT NULL DEFAULT 0;
ALTER TABLE people ADD COLUMN cover_user INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_faces_suggest ON faces (suggest_id) WHERE suggest_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS person_pairs (
  a      INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  b      INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  sim    REAL NOT NULL,
  answer TEXT,
  PRIMARY KEY (a, b)
);

-- 照片分的人物项跟着变:脸换了人(含删人时 SET NULL)、人改了名字 / 可见性 / "我" / 是否关键人物 → 标记相关的逻辑日
CREATE TRIGGER IF NOT EXISTS trg_derive_face_person AFTER UPDATE OF person_id ON faces
WHEN COALESCE(OLD.person_id, -1) != COALESCE(NEW.person_id, -1) BEGIN
  INSERT INTO derive_dirty (day, marked_at)
    SELECT (a.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM assets a WHERE a.id = NEW.asset_id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
CREATE TRIGGER IF NOT EXISTS trg_derive_person_upd AFTER UPDATE OF name, visibility, is_me, is_key ON people
WHEN COALESCE(OLD.name, '') != COALESCE(NEW.name, '') OR OLD.visibility != NEW.visibility OR OLD.is_me != NEW.is_me OR OLD.is_key != NEW.is_key BEGIN
  INSERT INTO derive_dirty (day, marked_at)
    SELECT DISTINCT (a.taken_at - 14400000) / 86400000, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
    FROM faces f JOIN assets a ON a.id = f.asset_id WHERE f.person_id = NEW.id
    ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
END;
