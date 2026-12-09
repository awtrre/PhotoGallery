-- 回忆只算有变化的部分(README「算法」):
-- 1) 每张参与照片(每组代表)和各主题原型的相似度,派生计算时顺手算好存起来(int16 小端,× 10000,顺序见 app_state('theme_keys')),
--    回忆每天不用再把全库的图片向量读出来算主题;
-- 2) 每条回忆记下这次选片的输入签名(候选照片、分数、名额、所在瞬间的显著性):签名没变就沿用上次选的,只有变了的才读图片向量重新选
ALTER TABLE asset_derived ADD COLUMN theme_sims BLOB;
ALTER TABLE memories ADD COLUMN pool_sig TEXT;
