-- Live 图的封面是视频里的哪一刻(毫秒,从原 MOV 的 still-image-time 元数据读出)。
-- 查看器自动播放 Live 时播封面之前的一小段、正好停在封面上。NULL = 还没读过;-1 = 读过但原文件里没有这个信息
ALTER TABLE assets ADD COLUMN still_ms INTEGER;
