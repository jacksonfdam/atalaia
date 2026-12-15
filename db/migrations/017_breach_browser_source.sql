-- Browser (Playwright) breach source — operator-authorized, credentialed
-- forum collection. The operator's forum username and password are stored in
-- the existing api_key_cipher column as an encrypted JSON blob (opaque to
-- everything but the connector); these two columns carry the rest:
--
--   config_json          — the non-secret login/search recipe for the generic
--                          'playwright' entry (login URL, selectors, search-URL
--                          template). The three forum presets keep their recipe
--                          in code and leave this null.
--   storage_state_cipher — an optional encrypted Playwright storageState
--                          (session cookies) escape hatch, so a forum behind a
--                          CAPTCHA/Cloudflare wall stays reachable without the
--                          collector ever trying to defeat the wall: the
--                          operator logs in by hand once and the session is
--                          replayed until it expires.

ALTER TABLE breach_source_config
    ADD COLUMN config_json jsonb,
    ADD COLUMN storage_state_cipher text;
