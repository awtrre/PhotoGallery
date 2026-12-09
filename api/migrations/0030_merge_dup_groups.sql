-- 近重复组并进 asset_derived:两张表都是每张照片一行、由派生计算一起删一起写,合成一张少写一遍。
-- 派生表随时可以重算:去掉 dup_groups,asset_derived 加两列;已经算过的天记进 derive_dirty,下一轮派生计算把这两列补上
DROP TABLE dup_groups;
ALTER TABLE asset_derived ADD COLUMN group_id TEXT; -- 近重复组(连拍):组里第一张的 id
ALTER TABLE asset_derived ADD COLUMN is_rep INTEGER; -- 1 = 每组的代表,精选和回忆每组最多用一张
CREATE INDEX idx_asset_derived_group ON asset_derived (group_id);
INSERT INTO derive_dirty (day, marked_at) SELECT DISTINCT day, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM asset_derived WHERE true
  ON CONFLICT(day) DO UPDATE SET marked_at = excluded.marked_at;
