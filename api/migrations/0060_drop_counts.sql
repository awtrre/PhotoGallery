-- 列表、搜索、各种张数和封面都改在浏览器本地照片库里算了(见 web/src/lib/photoStore.ts),
-- 这些为服务器端列表 / 计数接口维护的计数表没人读了:删掉表和维护它们的触发器,每次改照片、改标签、加相册少写几行。
-- 分析进度的总数也改用本地库的张数(/api/analysis/status 只读 analysis_counts 一行),month_counts 一起删。
-- tags 表从建库起就没用过(标签在 asset_tags 里),一起删。

DROP TRIGGER IF EXISTS trg_album_counts_album_del;
DROP TRIGGER IF EXISTS trg_album_counts_asset_del;
DROP TRIGGER IF EXISTS trg_album_counts_del;
DROP TRIGGER IF EXISTS trg_album_counts_ins;

DROP TRIGGER IF EXISTS trg_asset_counts_del;
DROP TRIGGER IF EXISTS trg_asset_counts_del_kinds;
DROP TRIGGER IF EXISTS trg_asset_counts_ins;
DROP TRIGGER IF EXISTS trg_asset_counts_kind_del;
DROP TRIGGER IF EXISTS trg_asset_counts_kind_ins;
DROP TRIGGER IF EXISTS trg_asset_counts_upd;

DROP TRIGGER IF EXISTS trg_category_counts_del;
DROP TRIGGER IF EXISTS trg_category_counts_ins;
DROP TRIGGER IF EXISTS trg_category_counts_upd;

DROP TRIGGER IF EXISTS trg_month_counts_del;
DROP TRIGGER IF EXISTS trg_month_counts_ins;
DROP TRIGGER IF EXISTS trg_month_counts_upd;

DROP TRIGGER IF EXISTS trg_tag_counts_arch;
DROP TRIGGER IF EXISTS trg_tag_counts_del;
DROP TRIGGER IF EXISTS trg_tag_counts_ins;

DROP TABLE IF EXISTS album_month_counts;
DROP TABLE IF EXISTS asset_counts;
DROP TABLE IF EXISTS category_counts;
DROP TABLE IF EXISTS month_counts;
DROP TABLE IF EXISTS tag_counts;
DROP TABLE IF EXISTS tags;
