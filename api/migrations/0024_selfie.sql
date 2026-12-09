-- assets.selfie:前置摄像头拍的(Selfies)。从 meta 里的镜头型号现算的虚拟列(VIRTUAL 不占空间,也不用回填),
-- iPhone / iPad 前置镜头的 LensModel 都带 "front"(如 "iPhone 13 front camera 2.71mm f/2.2")。视频没有镜头信息,不算
ALTER TABLE assets ADD COLUMN selfie INTEGER GENERATED ALWAYS AS (COALESCE(json_extract(meta, '$.lens') LIKE '%front%', 0)) VIRTUAL;
-- 只有几十张:部分索引只收自拍,按拍摄时间翻页
CREATE INDEX IF NOT EXISTS idx_assets_selfie ON assets (archived, taken_at DESC, id) WHERE selfie = 1;
