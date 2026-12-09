-- 拍摄信息(设备、镜头、光圈快门、地点等),JSON 文本;NULL 表示还没读取过
ALTER TABLE assets ADD COLUMN meta TEXT;
