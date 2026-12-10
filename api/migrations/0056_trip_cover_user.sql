-- 0056:旅行的封面是你自己选的(编辑旅行时点封面选的)。每天重算旅行时保留它,不换成自动挑的
ALTER TABLE trips ADD COLUMN cover_user INTEGER NOT NULL DEFAULT 0;
