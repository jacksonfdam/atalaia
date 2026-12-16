-- Watchlist terms in recon, and a model assessment for breach and recon hits.
--
-- Term dorks: a template now says what it targets. 'domain' templates are the
-- existing catalog (scoped with site:<domain> at build time). 'term' templates
-- carry {term} (and optionally {domain}) placeholders and search the operator's
-- own keywords, emails and usernames on known leak sites or inside their own
-- domains. A term asset is searched only when the operator opts it in
-- (recon_enabled), so nothing the operator did not choose reaches a provider.
--
-- The scan cursor moves from the template to the work unit (template, asset,
-- domain asset): one own-domain term template can cost more than a whole run's
-- budget once a watchlist holds hundreds of terms, so coverage must rotate per
-- unit. domain_asset_id is 0 when the unit has no domain (a primary key column
-- cannot be NULL).
--
-- Assessment: the model's summary and risk opinion, stored beside — never in
-- place of — the rule severity. notified_at is the send-once guard for the
-- assess-and-notify job. Existing rows are backfilled as already notified so
-- nothing old is announced again.

ALTER TABLE dork_templates
    ADD COLUMN IF NOT EXISTS target text NOT NULL DEFAULT 'domain'
        CHECK (target IN ('domain', 'term'));

ALTER TABLE monitored_assets
    ADD COLUMN IF NOT EXISTS recon_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS dork_scan_cursor (
    template_id     bigint NOT NULL REFERENCES dork_templates (id) ON DELETE CASCADE,
    asset_id        bigint NOT NULL REFERENCES monitored_assets (id) ON DELETE CASCADE,
    domain_asset_id bigint NOT NULL DEFAULT 0,
    last_scanned_at timestamptz NOT NULL,
    PRIMARY KEY (template_id, asset_id, domain_asset_id)
);

ALTER TABLE breach_incidents
    ADD COLUMN IF NOT EXISTS assessment jsonb,
    ADD COLUMN IF NOT EXISTS notified_at timestamptz;

ALTER TABLE dork_findings
    ADD COLUMN IF NOT EXISTS assessment jsonb,
    ADD COLUMN IF NOT EXISTS notified_at timestamptz;

UPDATE breach_incidents SET notified_at = created_at WHERE notified_at IS NULL;
UPDATE dork_findings    SET notified_at = created_at WHERE notified_at IS NULL;
