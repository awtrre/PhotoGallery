-- 0014:按月计数表加一列 recording(是否录屏)
--
-- 录屏的大类是"录屏"(由视频 udta 里的 auth = ReplayKitRecording 识别,类型仍是 video)。
-- 以后单独筛选录屏时也能直接读计数表,所以 month_counts / album_month_counts 和截图一样多分一格。
-- SQLite 改不了主键,两张表删掉重建;触发器和 0013 一样,只是多维护 recording 这一列。
-- 数字对不上时,把下面「用现有数据初始化」两段重新跑一遍即可。
--
-- ⚠ 执行后尽快部署新代码(旧代码不读 recording,继续能用,只是不会把新的录屏标成"录屏")。

DROP TABLE IF EXISTS month_counts;
DROP TABLE IF EXISTS album_month_counts;

CREATE TABLE month_counts (
  month      TEXT NOT NULL,
  archived   INTEGER NOT NULL,
  favorite   INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  screenshot INTEGER NOT NULL,
  recording  INTEGER NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, archived, favorite, kind, screenshot, recording)
);

CREATE TABLE album_month_counts (
  album_id   TEXT NOT NULL,
  month      TEXT NOT NULL,
  archived   INTEGER NOT NULL,
  favorite   INTEGER NOT NULL,
  kind       TEXT NOT NULL,
  screenshot INTEGER NOT NULL,
  recording  INTEGER NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (album_id, month, archived, favorite, kind, screenshot, recording)
);

-- 用现有数据初始化
DELETE FROM month_counts;
INSERT INTO month_counts (month, archived, favorite, kind, screenshot, recording, n)
SELECT strftime('%Y-%m', taken_at / 1000, 'unixepoch'), archived, favorite, kind, category IS '截图', category IS '录屏', COUNT(*)
FROM assets
GROUP BY 1, 2, 3, 4, 5, 6;

DELETE FROM album_month_counts;
INSERT INTO album_month_counts (album_id, month, archived, favorite, kind, screenshot, recording, n)
SELECT aa.album_id, strftime('%Y-%m', a.taken_at / 1000, 'unixepoch'), a.archived, a.favorite, a.kind, a.category IS '截图', a.category IS '录屏', COUNT(*)
FROM album_assets aa JOIN assets a ON a.id = aa.asset_id
GROUP BY 1, 2, 3, 4, 5, 6, 7;

-- ---------- 全库 ----------

DROP TRIGGER IF EXISTS trg_month_counts_ins;
CREATE TRIGGER trg_month_counts_ins AFTER INSERT ON assets
BEGIN
  INSERT INTO month_counts (month, archived, favorite, kind, screenshot, recording, n)
  VALUES (strftime('%Y-%m', NEW.taken_at / 1000, 'unixepoch'), NEW.archived, NEW.favorite, NEW.kind, NEW.category IS '截图', NEW.category IS '录屏', 1)
  ON CONFLICT DO UPDATE SET n = n + 1;
END;

DROP TRIGGER IF EXISTS trg_month_counts_del;
CREATE TRIGGER trg_month_counts_del AFTER DELETE ON assets
BEGIN
  UPDATE month_counts SET n = n - 1
  WHERE month = strftime('%Y-%m', OLD.taken_at / 1000, 'unixepoch') AND archived = OLD.archived AND favorite = OLD.favorite
    AND kind = OLD.kind AND screenshot = (OLD.category IS '截图') AND recording = (OLD.category IS '录屏');
  DELETE FROM month_counts WHERE n <= 0;
END;

-- 改了拍摄时间(换月份)、归档、收藏、类型、是否截图:旧的一格减一,新的一格加一
DROP TRIGGER IF EXISTS trg_month_counts_upd;
CREATE TRIGGER trg_month_counts_upd AFTER UPDATE OF taken_at, archived, favorite, kind, category ON assets
WHEN strftime('%Y-%m', OLD.taken_at / 1000, 'unixepoch') != strftime('%Y-%m', NEW.taken_at / 1000, 'unixepoch')
  OR OLD.archived != NEW.archived OR OLD.favorite != NEW.favorite OR OLD.kind != NEW.kind
  OR (OLD.category IS '截图') != (NEW.category IS '截图')
  OR (OLD.category IS '录屏') != (NEW.category IS '录屏')
BEGIN
  UPDATE month_counts SET n = n - 1
  WHERE month = strftime('%Y-%m', OLD.taken_at / 1000, 'unixepoch') AND archived = OLD.archived AND favorite = OLD.favorite
    AND kind = OLD.kind AND screenshot = (OLD.category IS '截图') AND recording = (OLD.category IS '录屏');
  INSERT INTO month_counts (month, archived, favorite, kind, screenshot, recording, n)
  VALUES (strftime('%Y-%m', NEW.taken_at / 1000, 'unixepoch'), NEW.archived, NEW.favorite, NEW.kind, NEW.category IS '截图', NEW.category IS '录屏', 1)
  ON CONFLICT DO UPDATE SET n = n + 1;
  DELETE FROM month_counts WHERE n <= 0;

  -- 这张照片所在的每个相册也一样
  UPDATE album_month_counts SET n = n - 1
  WHERE album_id IN (SELECT album_id FROM album_assets WHERE asset_id = NEW.id)
    AND month = strftime('%Y-%m', OLD.taken_at / 1000, 'unixepoch') AND archived = OLD.archived AND favorite = OLD.favorite
    AND kind = OLD.kind AND screenshot = (OLD.category IS '截图') AND recording = (OLD.category IS '录屏');
  INSERT INTO album_month_counts (album_id, month, archived, favorite, kind, screenshot, recording, n)
  SELECT album_id, strftime('%Y-%m', NEW.taken_at / 1000, 'unixepoch'), NEW.archived, NEW.favorite, NEW.kind, NEW.category IS '截图', NEW.category IS '录屏', 1
  FROM album_assets WHERE asset_id = NEW.id
  ON CONFLICT DO UPDATE SET n = n + 1;
  DELETE FROM album_month_counts WHERE n <= 0 AND album_id IN (SELECT album_id FROM album_assets WHERE asset_id = NEW.id);
END;

-- ---------- 相册 ----------

DROP TRIGGER IF EXISTS trg_album_counts_ins;
CREATE TRIGGER trg_album_counts_ins AFTER INSERT ON album_assets
BEGIN
  INSERT INTO album_month_counts (album_id, month, archived, favorite, kind, screenshot, recording, n)
  SELECT NEW.album_id, strftime('%Y-%m', taken_at / 1000, 'unixepoch'), archived, favorite, kind, category IS '截图', category IS '录屏', 1
  FROM assets WHERE id = NEW.asset_id
  ON CONFLICT DO UPDATE SET n = n + 1;
END;

-- 照片已经被删掉(删照片时级联删关联)就查不到它,这里什么都不做;那种情况由下面的 trg_album_counts_asset_del 先减掉
DROP TRIGGER IF EXISTS trg_album_counts_del;
CREATE TRIGGER trg_album_counts_del AFTER DELETE ON album_assets
BEGIN
  UPDATE album_month_counts SET n = n - 1
  WHERE album_id = OLD.album_id
    AND (month, archived, favorite, kind, screenshot, recording) =
        (SELECT strftime('%Y-%m', taken_at / 1000, 'unixepoch'), archived, favorite, kind, category IS '截图', category IS '录屏' FROM assets WHERE id = OLD.asset_id);
  DELETE FROM album_month_counts WHERE album_id = OLD.album_id AND n <= 0;
END;

-- 删照片:趁照片和关联都还在,先把它所在相册的计数减掉
DROP TRIGGER IF EXISTS trg_album_counts_asset_del;
CREATE TRIGGER trg_album_counts_asset_del BEFORE DELETE ON assets
BEGIN
  UPDATE album_month_counts SET n = n - 1
  WHERE album_id IN (SELECT album_id FROM album_assets WHERE asset_id = OLD.id)
    AND month = strftime('%Y-%m', OLD.taken_at / 1000, 'unixepoch') AND archived = OLD.archived AND favorite = OLD.favorite
    AND kind = OLD.kind AND screenshot = (OLD.category IS '截图') AND recording = (OLD.category IS '录屏');
  DELETE FROM album_month_counts WHERE n <= 0 AND album_id IN (SELECT album_id FROM album_assets WHERE asset_id = OLD.id);
END;

-- 删相册:计数整个清掉
DROP TRIGGER IF EXISTS trg_album_counts_album_del;
CREATE TRIGGER trg_album_counts_album_del AFTER DELETE ON albums
BEGIN
  DELETE FROM album_month_counts WHERE album_id = OLD.id;
END;
