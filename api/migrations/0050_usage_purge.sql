-- 删掉已经采集的查看器行为(放大、详情、播放、复制、停留、修改、从回忆里移出、最后主动用过的时间),次数改成只记有没有(5.7)
UPDATE asset_usage SET views = MIN(views, 1), shares = MIN(shares, 1);
DELETE FROM asset_usage WHERE viewed_at IS NULL AND shares = 0;
ALTER TABLE asset_usage DROP COLUMN zooms;
ALTER TABLE asset_usage DROP COLUMN infos;
ALTER TABLE asset_usage DROP COLUMN plays;
ALTER TABLE asset_usage DROP COLUMN copies;
ALTER TABLE asset_usage DROP COLUMN lingers;
ALTER TABLE asset_usage DROP COLUMN edits;
ALTER TABLE asset_usage DROP COLUMN rejects;
ALTER TABLE asset_usage DROP COLUMN acted_at;
