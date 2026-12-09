-- 照片在地图上的坐标:手动选的地点带了坐标就用它,否则用拍摄时的 GPS;地点被手动清空('{}')的不上地图。
-- 虚拟列,不占空间、不用回填,写 location / meta 时自动跟着变
ALTER TABLE assets ADD COLUMN geo_lat REAL GENERATED ALWAYS AS (
  CASE
    WHEN location = '{}' THEN NULL
    WHEN json_valid(location) AND json_extract(location, '$.lat') IS NOT NULL THEN json_extract(location, '$.lat')
    WHEN json_valid(meta) THEN json_extract(meta, '$.lat')
  END
) VIRTUAL;
ALTER TABLE assets ADD COLUMN geo_lon REAL GENERATED ALWAYS AS (
  CASE
    WHEN location = '{}' THEN NULL
    WHEN json_valid(location) AND json_extract(location, '$.lat') IS NOT NULL THEN json_extract(location, '$.lon')
    WHEN json_valid(meta) THEN json_extract(meta, '$.lon')
  END
) VIRTUAL;

-- 只收有坐标的照片(几百张):地图一次取全部、按时间找离某张照片最近的位置,都只读这几百行
CREATE INDEX IF NOT EXISTS idx_assets_geo ON assets (taken_at) WHERE geo_lat IS NOT NULL;

-- 地点搜索也能搜到区和具体地名(和 0009 一样不区分大小写)
CREATE INDEX IF NOT EXISTS idx_assets_district_nc ON assets (json_extract(location, '$.district') COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_assets_name_nc ON assets (json_extract(location, '$.name') COLLATE NOCASE);
