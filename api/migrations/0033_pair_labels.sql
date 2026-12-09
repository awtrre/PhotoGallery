-- 0033:A/B 标注(README「算法」)。一次给两张同大类、不同重复组的照片,问哪张更值得留。
-- a < b(按 asset_id 排好再存,同一对只有一行);winner:a / b / tie(差不多)/ none(都不值得留)。
-- 以后用 Bradley-Terry 拟合美学的个人化修正(存进 prototypes 'aes_personal');tie 当平局,none 当平局且两张都偏低。只新增表,不改已有数据。
CREATE TABLE IF NOT EXISTS pair_labels (
  a          TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  b          TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  winner     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
