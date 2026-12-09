-- 照片说明(详情栏里的 Add a Caption),纯文本;NULL 表示没写过
ALTER TABLE assets ADD COLUMN caption TEXT;
