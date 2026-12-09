-- albums.source 是给"自动生成的相册集"准备的(manual / auto),那个功能早就去掉了,现在只有手动建的相册集,这一列恒为 'manual'。
-- 代码已经不再读写它(先部署代码再跑这个迁移)
ALTER TABLE albums DROP COLUMN source;
