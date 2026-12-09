-- 0037:旅行的日摘要(README「算法」)。每个逻辑日一行,跟着派生计算的脏日期刷新;
-- 旅行只在这张表上算,不再每次读整库照片。只新增表,不改已有数据;建好后要跑一次 POST /api/admin/trips?full=1 填满。
-- places:当天到过的城市 JSON [[城市, 省, 国家, 张数, 平均纬度, 平均经度], ...];last_city:最后一张带坐标照片所在的城市。
-- 当天照片全没了也留一行(photos = 0),updated_at 让旅行知道这天变了。
CREATE TABLE IF NOT EXISTS trip_days (
  day         INTEGER PRIMARY KEY,
  photos      INTEGER NOT NULL,
  shots       INTEGER NOT NULL,   -- 摄影类
  scenery     INTEGER NOT NULL,   -- 风景 + 城市
  abroad      INTEGER NOT NULL,
  ticket      INTEGER NOT NULL,
  last_city   TEXT,
  cover_id    TEXT,
  cover_score REAL,
  places      TEXT NOT NULL DEFAULT '[]',
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trip_days_updated ON trip_days (updated_at);
