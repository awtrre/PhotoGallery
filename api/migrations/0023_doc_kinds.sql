-- 0023:文档大类的细分子类(供 Collections 页 Receipts / Handwriting / Illustrations / QR Codes 筛选)
--
-- kind 取值:receipt(票据/小票/发票/收据)、handwriting(手写内容)、illustration(插画/绘画/漫画)、qrcode(画面里有二维码)。
-- 一张照片可以多选,也可以一个都不是;已判定但都不属于时写一行 kind = '' 占位(和 asset_tags 的 '' 占位同一个习惯),表示已处理过不再重复。

CREATE TABLE IF NOT EXISTS asset_doc_kinds (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  PRIMARY KEY (asset_id, kind)
);

-- 按 kind 查 asset_id(覆盖索引)
CREATE INDEX IF NOT EXISTS idx_asset_doc_kinds_kind ON asset_doc_kinds (kind, asset_id);
