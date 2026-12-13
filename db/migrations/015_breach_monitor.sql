-- Breach Monitor — watch the operator's own assets (domains, company emails,
-- usernames, keywords, password hashes) for exposure in breach dumps, stealer
-- logs, paste sites and vendor dark-web feeds, and raise incidents on the same
-- notification channels the vulnerability pipeline already uses.
--
-- This is the vulnerability pipeline's shape turned inward: instead of "which
-- CVE touches which repository" it answers "which piece of leaked content
-- touches which monitored asset". Four new tables plus two small operator-state
-- tables mirror the feed registry's enable/disable + per-source secret pattern.
--
-- Content that can carry a plaintext credential is never stored in the clear:
-- breach_findings.evidence_cipher holds it AES-256-GCM encrypted (crypto.js),
-- evidence_hint holds a masked display string, and the incident summary in
-- breach_incidents.evidence is redacted (counts and metadata only).

-- The assets an operator asks Atalaia to watch. Soft-deleted like repositories,
-- so an import or a re-add never silently resurrects a row the operator removed.
CREATE TABLE IF NOT EXISTS monitored_assets (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind        text NOT NULL,
    value       text NOT NULL,
    pattern     text,
    label       text,
    enabled     boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz
);

-- One live asset per (kind, value). A deleted row does not block re-adding the
-- same asset, hence the partial index rather than a plain UNIQUE constraint.
CREATE UNIQUE INDEX IF NOT EXISTS idx_monitored_assets_live
    ON monitored_assets (kind, value)
    WHERE deleted_at IS NULL;

-- Every proven or unverified match of an asset against a piece of collected
-- content. verdict follows the matcher: 'match' (justified) or 'unverified'
-- (kept with a reason, never claimed as a clean hit). A finding is never
-- cleared here — clearing is the matcher refusing to emit it in the first place.
CREATE TABLE IF NOT EXISTS breach_findings (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id        bigint NOT NULL REFERENCES monitored_assets (id) ON DELETE CASCADE,
    asset_kind      text NOT NULL,
    asset_value     text NOT NULL,
    source_name     text NOT NULL,
    source_ref      text,
    match_kind      text NOT NULL DEFAULT 'exact',
    verdict         text NOT NULL DEFAULT 'match',
    reason          text,
    -- The matched content, which may contain a plaintext credential: encrypted
    -- at rest, decrypted only when an operator deliberately reveals it.
    evidence_cipher text,
    -- A masked form safe to render and to put in an alert (e.g. "you@co.com:••••").
    evidence_hint   text,
    severity        text NOT NULL DEFAULT 'UNKNOWN',
    observed_at     timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_breach_findings_asset  ON breach_findings (asset_id);
CREATE INDEX IF NOT EXISTS idx_breach_findings_source ON breach_findings (source_name);

-- The deduplicated, status-bearing unit an operator acts on. fingerprint folds
-- repeat sightings of the same leak into one row; the status lifecycle reuses
-- the vulnerability lifecycle (OPEN → ACKNOWLEDGED → RESOLVED). evidence holds a
-- redacted summary only — never a secret.
CREATE TABLE IF NOT EXISTS breach_incidents (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    fingerprint        text NOT NULL UNIQUE,
    title              text NOT NULL,
    severity           text NOT NULL DEFAULT 'UNKNOWN',
    status             text NOT NULL DEFAULT 'OPEN',
    asset_id           bigint REFERENCES monitored_assets (id) ON DELETE SET NULL,
    source_name        text,
    record_count       integer NOT NULL DEFAULT 1,
    evidence           jsonb NOT NULL DEFAULT '{}'::jsonb,
    first_seen_at      timestamptz NOT NULL DEFAULT now(),
    last_seen_at       timestamptz NOT NULL DEFAULT now(),
    status_changed_by  text,
    status_changed_at  timestamptz,
    resolved_at        timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_breach_incidents_status ON breach_incidents (status);
CREATE INDEX IF NOT EXISTS idx_breach_incidents_asset  ON breach_incidents (asset_id);

-- Operator overrides for a breach source's registry default on/off state.
-- Only changed rows live here, exactly like feed_state.
CREATE TABLE IF NOT EXISTS breach_source_state (
    name        text PRIMARY KEY,
    enabled     boolean NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  text
);

-- Per-vendor API credentials, one row per source. The key is encrypted at rest
-- (api_key_cipher) and never returned through the API — the console sees only
-- api_key_hint, mirroring llm_config / slack_config / email_config.
CREATE TABLE IF NOT EXISTS breach_source_config (
    name            text PRIMARY KEY,
    api_key_cipher  text,
    api_key_hint    text,
    base_url        text,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    updated_by      text
);
