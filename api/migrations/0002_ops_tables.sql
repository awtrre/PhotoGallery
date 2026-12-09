-- 失败记录: 入库/转换/归位失败、AI 打标签失败都记在这里,成功后自动删除
CREATE TABLE IF NOT EXISTS failed_jobs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  type            TEXT NOT NULL,              -- ingest(入库/转换/归位) / tag(AI 打标签)
  target          TEXT NOT NULL,              -- ingest: R2 文件路径;tag: 资产 ID
  error           TEXT NOT NULL,              -- 最近一次失败的原因
  permanent       INTEGER NOT NULL DEFAULT 0, -- 1: 队列判断重试也没用,不再自动重试
  attempts        INTEGER NOT NULL DEFAULT 1, -- 最近一次失败时,队列已经尝试的次数
  cron_attempts   INTEGER NOT NULL DEFAULT 0, -- 定时任务已经失败的次数,满 3 次定时任务就不再碰它
  first_failed_at INTEGER NOT NULL,
  failed_at       INTEGER NOT NULL,
  retried_at      INTEGER,                    -- 最近一次手动重试的时间
  UNIQUE (type, target)
);
CREATE INDEX IF NOT EXISTS idx_failed_recent ON failed_jobs (failed_at DESC);

-- 定时任务上次运行结果等小状态
CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- 已经发出去的文件序号(同一天的 -1、-2、-3...),保证同时归位/上传多个文件不会重名
CREATE TABLE IF NOT EXISTS id_claims (
  day        TEXT NOT NULL,                   -- 2026-12-02
  seq        INTEGER NOT NULL,
  claimed_at INTEGER NOT NULL,
  PRIMARY KEY (day, seq)
);

-- 新文件归位的进行中记录: 原位置 → 新位置,搬完就删;中断后靠它接着做
CREATE TABLE IF NOT EXISTS relocations (
  src        TEXT PRIMARY KEY,
  dest       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
