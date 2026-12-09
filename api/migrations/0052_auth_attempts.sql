-- 访问口令输错计数(见 src/auth.ts):按来源(IPv4 地址 / IPv6 前 64 位)记连续输错次数和锁到什么时候。
-- 输对就删掉那一行;一天没再输错,次数从头算。没设 PASSCODE 时用不到这张表
CREATE TABLE IF NOT EXISTS auth_attempts (
  ip           TEXT PRIMARY KEY,
  fails        INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at   INTEGER NOT NULL
);
