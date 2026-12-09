-- 0036:旅行可以移出照片、你起的名字单独记。
-- excluded:从这次旅行里移出的照片 id(JSON 数组),点进去时不显示,也不算数量、不当封面。
-- named:标题是你起的(确认"可能的旅行"时起的名字),重算时不按地点改;否则每次重算按地点重新起名。
-- src = user 的不再"重算不覆盖":重算时和它日期重叠的检测结果会更新它的日期、地点、数量、封面(状态、移出的照片、你起的名字保留)。
ALTER TABLE trips ADD COLUMN excluded TEXT NOT NULL DEFAULT '[]';
ALTER TABLE trips ADD COLUMN named INTEGER NOT NULL DEFAULT 0;
UPDATE trips SET named = 1 WHERE src = 'user' AND status = 'trip' AND title IS NOT NULL;
