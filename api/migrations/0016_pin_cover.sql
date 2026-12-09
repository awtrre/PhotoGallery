-- Pinned 里智能集合(Favorites、Videos……)自己选的封面;NULL 或这张不再符合条件时用最新的一张
ALTER TABLE pins ADD COLUMN cover_id TEXT;
