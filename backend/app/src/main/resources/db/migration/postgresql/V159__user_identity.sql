-- The existing PK and every FK keep their original values. Its historical
-- spelling telegram_user_id denotes the internal actor, never proof of a link.
ALTER TABLE users ADD COLUMN telegram_subject BIGINT;
UPDATE users SET telegram_subject = telegram_user_id;
ALTER TABLE users ADD CONSTRAINT uq_users_telegram_subject UNIQUE (telegram_subject);
-- Until the bot, legacy JWTs and the shared client support unequal identifiers,
-- a conflicting assignment must fail rather than silently switch principals.
ALTER TABLE users ADD CONSTRAINT users_telegram_compat CHECK (
    telegram_subject IS NULL OR telegram_subject = telegram_user_id
);
