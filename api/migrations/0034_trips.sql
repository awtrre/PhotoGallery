-- 0034:Trips(README「算法」)。每次派生计算做完后重算(算法见 src/trips.ts),只新增表,不改已有数据。
-- status:trip = 旅行;suspected = 没有地点证据的"可能的旅行",等你确认;hidden = 你否掉的。
-- src:auto = 自动检出,每次重算整批替换;user = 你确认、改名或否掉过的,重算不覆盖(和它日期重叠的自动结果直接丢掉)。
-- id = 't-' + 第一天的逻辑日编号。照片不单独存:点进去按日期范围查(第一天到最后一天的摄影类照片)。
CREATE TABLE IF NOT EXISTS trips (
  id          TEXT PRIMARY KEY,
  start_day   INTEGER NOT NULL,
  end_day     INTEGER NOT NULL,
  status      TEXT NOT NULL,
  src         TEXT NOT NULL DEFAULT 'auto',
  title       TEXT,               -- suspected 的为 NULL
  places      TEXT,               -- 目的地城市(JSON 数组,照片多的在前)
  photo_count INTEGER NOT NULL,   -- 摄影类照片数(大类不是截图 / 文档 / 录屏)
  cover_id    TEXT,
  ongoing     INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trips_start ON trips (start_day);
