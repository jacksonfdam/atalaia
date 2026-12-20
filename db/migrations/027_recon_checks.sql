-- Recon checks: verdicts about the DNS an operator already publishes for their own
-- domains — a CNAME that points at something nobody owns (subdomain takeover) and
-- an SPF / DMARC setup that lets anyone send mail as the domain.
--
-- A check is not inventory (recon_surface_items) and not a search hit
-- (dork_findings): it has a severity, evidence and a fix, and it clears itself
-- when a later run proves the problem gone. `resolved_by` says who cleared it:
-- 'auto' findings reopen if the problem returns, an 'operator' resolve stays.
--
-- Nothing here is a secret: the evidence is public DNS records, so it is stored
-- in the clear.

ALTER TABLE recon_runs DROP CONSTRAINT IF EXISTS recon_runs_kind_check;
ALTER TABLE recon_runs
    ADD CONSTRAINT recon_runs_kind_check CHECK (kind IN ('dork', 'surface', 'checks'));

CREATE TABLE IF NOT EXISTS recon_checks (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id           bigint      NOT NULL REFERENCES monitored_assets (id) ON DELETE CASCADE,
    check_id           text        NOT NULL,
    subject            text        NOT NULL,
    severity           text        NOT NULL,
    verdict            text        NOT NULL CHECK (verdict IN ('confirmed', 'unverified')),
    reason             text,
    evidence           jsonb       NOT NULL DEFAULT '{}'::jsonb,
    status             text        NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
    resolved_by        text        CHECK (resolved_by IN ('auto', 'operator')),
    first_observed_at  timestamptz NOT NULL DEFAULT now(),
    observed_at        timestamptz NOT NULL DEFAULT now(),
    acknowledged_at    timestamptz,
    resolved_at        timestamptz,
    notified_at        timestamptz,
    notified_channels  jsonb,
    -- Set in the same transaction that finds the problem, cleared once an alert was attempted:
    -- a worker that dies in between leaves the alert owed, not lost.
    alert_owed         boolean     NOT NULL DEFAULT false,
    UNIQUE (asset_id, check_id, subject)
);
CREATE INDEX IF NOT EXISTS idx_recon_checks_status_severity ON recon_checks (status, severity);
CREATE INDEX IF NOT EXISTS idx_recon_checks_owed ON recon_checks (id) WHERE alert_owed;
CREATE INDEX IF NOT EXISTS idx_recon_checks_asset ON recon_checks (asset_id, observed_at DESC);
