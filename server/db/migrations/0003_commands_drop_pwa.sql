-- Destructive: drops the PWA tables and the legacy pending_* signals.
-- Run manually against production only after deploying the matching server
-- and desktop builds.

BEGIN;

ALTER TABLE monitor_commands RENAME TO commands;
ALTER TABLE commands ADD COLUMN type TEXT NOT NULL DEFAULT 'monitor';
ALTER TABLE commands ALTER COLUMN type DROP DEFAULT;
ALTER INDEX IF EXISTS monitor_commands_desktop_state_idx RENAME TO commands_desktop_state_idx;
DROP INDEX IF EXISTS monitor_commands_chat_idx;
CREATE INDEX IF NOT EXISTS commands_state_created_idx ON commands (state, created_at);

-- Anything still open from the old flow will never be replied to.
UPDATE commands SET state = 'expired' WHERE state IN ('pending', 'delivered');

ALTER TABLE desktop_devices DROP COLUMN IF EXISTS pending_monitor_at;
ALTER TABLE desktop_devices DROP COLUMN IF EXISTS pending_release_at;

DROP TABLE IF EXISTS web_push_subscriptions;
DROP TABLE IF EXISTS pairings;
DROP TABLE IF EXISTS client_devices;

COMMIT;
