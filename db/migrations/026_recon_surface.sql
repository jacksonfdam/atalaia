-- The Recon Monitor's attack surface: what public, passive sources say about
-- the operator's own domains (subdomains and certificates from Certificate
-- Transparency logs; open ports and services from internet-scan datasets), and
-- how that changes from one run to the next.
--
-- Nothing here comes from a packet Atalaia sent to the target: every source
-- reads a third party's published data.

-- One row per recon run, dork scan or surface collection, so "what changed
-- since the last scan" has a scan to point at.
CREATE TABLE IF NOT EXISTS recon_runs (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind         text        NOT NULL CHECK (kind IN ('dork', 'surface')),
    status       text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'partial', 'failed')),
    started_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    summary      jsonb       NOT NULL DEFAULT '{}'::jsonb,
    error        text
);
CREATE INDEX IF NOT EXISTS idx_recon_runs_kind_started ON recon_runs (kind, started_at DESC);

-- What is on the surface now, and what was. A row is never deleted when its
-- item disappears: removed_at says when it stopped being seen, and a later
-- sighting clears it again.
CREATE TABLE IF NOT EXISTS recon_surface_items (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id           bigint      NOT NULL REFERENCES monitored_assets (id) ON DELETE CASCADE,
    kind               text        NOT NULL CHECK (kind IN ('subdomain', 'certificate', 'port', 'service')),
    value              text        NOT NULL,
    source             text        NOT NULL,
    details            jsonb       NOT NULL DEFAULT '{}'::jsonb,
    first_seen_run_id  bigint REFERENCES recon_runs (id) ON DELETE SET NULL,
    last_seen_run_id   bigint REFERENCES recon_runs (id) ON DELETE SET NULL,
    first_seen_at      timestamptz NOT NULL DEFAULT now(),
    last_seen_at       timestamptz NOT NULL DEFAULT now(),
    removed_at         timestamptz,
    UNIQUE (asset_id, kind, value)
);

-- The change history: one row each time an item appears or disappears.
CREATE TABLE IF NOT EXISTS recon_surface_changes (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    asset_id  bigint      NOT NULL REFERENCES monitored_assets (id) ON DELETE CASCADE,
    run_id    bigint REFERENCES recon_runs (id) ON DELETE SET NULL,
    kind      text        NOT NULL,
    value     text        NOT NULL,
    change    text        NOT NULL CHECK (change IN ('added', 'removed')),
    at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_recon_surface_changes_asset_at ON recon_surface_changes (asset_id, at DESC);
