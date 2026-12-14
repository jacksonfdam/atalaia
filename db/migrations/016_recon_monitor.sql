-- Recon Monitor — watch what a search engine already indexes about the
-- operator's own domains: exposed files, configs, login portals, directory
-- listings, error pages and leaked credentials, found through Google-dork
-- queries (the Google Hacking Database and curated collections).
--
-- This is the Breach Monitor's shape applied to a different question. The Breach
-- Monitor answers "is our leaked data for sale"; the Recon Monitor answers "what
-- are we leaking in plain sight that anyone with a search box can find". It
-- reuses monitored_assets (kind = DOMAIN) as targets and mirrors the breach
-- source pattern for pluggable search providers (enable/disable + per-provider
-- encrypted key).
--
-- Passive mode (catalog + checklist) needs only dork_templates. Active mode adds
-- the search providers and records dork_findings. A result snippet can carry a
-- plaintext credential, so it is never stored in the clear: dork_findings holds
-- evidence_cipher (AES-256-GCM, crypto.js) and a masked evidence_hint only.

-- The dork catalog: GHDB + collection templates an operator browses, renders
-- into a recon checklist, or runs in an active scan. The raw dork is kept
-- verbatim; scoping to a domain (site:<domain> <dork>) is applied at build time.
-- last_scanned_at is the active-scan budget cursor: a run walks templates
-- least-recently-scanned first, so hitting the per-run budget rotates coverage
-- across runs instead of stranding templates late in the catalog.
CREATE TABLE IF NOT EXISTS dork_templates (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    source          text NOT NULL,
    external_id     text NOT NULL,
    category        text NOT NULL DEFAULT 'OTHER',
    title           text,
    dork            text NOT NULL,
    description     text,
    severity_hint   text,
    tags            jsonb NOT NULL DEFAULT '[]'::jsonb,
    enabled         boolean NOT NULL DEFAULT true,
    last_scanned_at timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source, external_id)
);

CREATE INDEX IF NOT EXISTS idx_dork_templates_category ON dork_templates (category);
-- The scan cursor order: enabled templates, least-recently-scanned first.
CREATE INDEX IF NOT EXISTS idx_dork_templates_scan ON dork_templates (last_scanned_at NULLS FIRST)
    WHERE enabled;

-- One hit: a search result a dork surfaced for a monitored domain. The
-- OPEN → ACKNOWLEDGED → RESOLVED lifecycle lives directly on the finding (a dork
-- hit is a single actionable URL, so there is no separate incident table).
-- UNIQUE (asset_id, template_id, url) drives the re-sighting upsert: a standing
-- exposure seen again bumps observed_at and leaves the operator's status alone.
CREATE TABLE IF NOT EXISTS dork_findings (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id          bigint NOT NULL REFERENCES monitored_assets (id) ON DELETE CASCADE,
    asset_value       text NOT NULL,
    template_id       bigint NOT NULL REFERENCES dork_templates (id) ON DELETE CASCADE,
    category          text,
    provider          text NOT NULL,
    url               text NOT NULL,
    title             text,
    -- The result snippet, which may contain a plaintext credential: encrypted at
    -- rest, decrypted only when an operator deliberately reveals it.
    evidence_cipher   text,
    -- A masked form safe to render and to put in an alert.
    evidence_hint     text,
    verdict           text NOT NULL DEFAULT 'match',
    reason            text,
    severity          text NOT NULL DEFAULT 'UNKNOWN',
    status            text NOT NULL DEFAULT 'OPEN',
    first_observed_at timestamptz NOT NULL DEFAULT now(),
    observed_at       timestamptz NOT NULL DEFAULT now(),
    acknowledged_at   timestamptz,
    resolved_at       timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (asset_id, template_id, url)
);

CREATE INDEX IF NOT EXISTS idx_dork_findings_asset    ON dork_findings (asset_id);
CREATE INDEX IF NOT EXISTS idx_dork_findings_status   ON dork_findings (status);
CREATE INDEX IF NOT EXISTS idx_dork_findings_severity ON dork_findings (severity);

-- Operator overrides for a search provider's registry default on/off state.
-- Only changed rows live here, exactly like breach_source_state / feed_state.
CREATE TABLE IF NOT EXISTS search_provider_state (
    name        text PRIMARY KEY,
    enabled     boolean NOT NULL,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  text
);

-- Per-provider API credentials, one row per provider. The key is encrypted at
-- rest (api_key_cipher) and never returned through the API — the console sees
-- only api_key_hint, mirroring breach_source_config.
CREATE TABLE IF NOT EXISTS search_provider_config (
    name            text PRIMARY KEY,
    api_key_cipher  text,
    api_key_hint    text,
    base_url        text,
    updated_at      timestamptz NOT NULL DEFAULT now(),
    updated_by      text
);
