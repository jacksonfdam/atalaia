-- Which channels each alert reached.
--
-- notified_at said only that the alert went out. The console shows the channels
-- beside it ("Alerted at ... Slack · Telegram"), so each send records one entry
-- per configured channel: { "channel": "slack", "ok": true }. A channel that was
-- not configured has no entry; one that failed has ok false. NULL means the row
-- was alerted before this column existed, or not alerted yet.
ALTER TABLE breach_incidents ADD COLUMN IF NOT EXISTS notified_channels jsonb;
ALTER TABLE dork_findings    ADD COLUMN IF NOT EXISTS notified_channels jsonb;
