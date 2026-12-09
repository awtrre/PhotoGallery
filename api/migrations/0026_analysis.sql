-- 0026:回忆 / 人物 / 精选 / 最近几天 / 旅行的第 1 步(见README「算法」)
--
-- 1) assets.time_src / tz_min:拍摄时间的来源和拍摄地时区。新上传在入库时写;存量要回读原图 EXIF,另外跑
-- 2) asset_analysis:浏览器里算的图片向量(MobileCLIP2-S0)、美学分、实用图分、清晰度和曝光,每张一行
-- 3) faces / people / face_rejects:人脸、人物、"这不是 X"
-- 4) prototypes:文本原型向量和其他按模型存的常量(全库均值、美学修正等)
--
-- 向量 BLOB 的格式:4 字节小端 float32 scale + n 字节 int8,原向量 ≈ int8 × scale / 127,用前再 L2 归一化。
-- 只新增,不改已有数据。

ALTER TABLE assets ADD COLUMN time_src TEXT;   -- exif / name / upload;NULL = 还没判定
ALTER TABLE assets ADD COLUMN tz_min INTEGER;  -- 拍摄地相对 UTC 的分钟数(+480 = 北京);NULL = 不知道

CREATE TABLE IF NOT EXISTS asset_analysis (
  asset_id    TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  clip_model  TEXT NOT NULL,        -- 如 'mobileclip2-s0-fp32@1'
  clip        BLOB NOT NULL,        -- 512 维
  aes         REAL,                 -- 美学分(从 LAION 蒸馏,约 1~10)
  utility     REAL,                 -- 实用图原始分
  face_model  TEXT NOT NULL,        -- 如 'yunet-2023mar+w600k_mbf@1'
  sharp       REAL,                 -- 清晰度:3×3 格拉普拉斯方差的最大值
  bright      REAL,                 -- 平均亮度 0~1
  dark_frac   REAL,                 -- 过暗像素比例
  over_frac   REAL,                 -- 过曝像素比例
  face_count  INTEGER NOT NULL DEFAULT 0,
  computed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS people (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL DEFAULT 'person',  -- person / pet
  name          TEXT,
  is_me         INTEGER NOT NULL DEFAULT 0,
  visibility    TEXT NOT NULL DEFAULT 'normal',  -- normal / favorite / less / hidden
  cover_face_id INTEGER,
  exemplars     BLOB,               -- 最多 20 个范例脸的向量拼接
  group_count   INTEGER,            -- 出现在多少个重复组(不是脸数)
  day_count     INTEGER,            -- 出现在多少个逻辑日
  last_day      INTEGER,
  rank          REAL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS faces (
  id        INTEGER PRIMARY KEY,
  asset_id  TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,  -- 0~1,相对转正后的图
  px        INTEGER NOT NULL,       -- 在 1600 预览图上的短边像素
  det       REAL NOT NULL,          -- 检测置信度
  yaw       REAL,                   -- 由 5 个关键点估的左右转角(度)
  sharp     REAL,                   -- 人脸框内清晰度
  emb       BLOB NOT NULL,          -- 512 维
  person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
  src       TEXT NOT NULL DEFAULT 'auto'  -- auto / user(你确认过,自动流程不再改)
);
CREATE INDEX IF NOT EXISTS idx_faces_asset ON faces (asset_id);
CREATE INDEX IF NOT EXISTS idx_faces_person ON faces (person_id);

CREATE TABLE IF NOT EXISTS face_rejects (
  face_id   INTEGER NOT NULL REFERENCES faces(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (face_id, person_id)
);

CREATE TABLE IF NOT EXISTS prototypes (
  key   TEXT NOT NULL,              -- 'mean'、'aes'、'utility:chat'、'theme:beach'、'aes_personal' 等
  model TEXT NOT NULL,              -- 对应的 clip_model
  vec   BLOB NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (key, model)
);
