-- deepdarkCTI as a runtime source catalog, and the rotation cursor of the
-- dark-web sources that read it.
--
-- Rows come from fastfire/deepdarkCTI's Markdown tables, fetched at runtime and
-- never committed to the repository. A row that disappears upstream is marked
-- removed rather than deleted, so a bad upstream commit cannot erase history and
-- a returning row is the same row. guard_rejection records why a clearweb
-- address from the catalog will not be fetched (see catalogUrlGuard.js).
--
-- darkweb_catalog_state is one row per category: the last refresh's outcome
-- ('ok', 'EMPTY' when the file parsed to nothing and the previous rows were
-- kept, 'failed'), and the ETag for a conditional GET next time.
--
-- darkweb_scan_cursor rotates bounded work across runs: the dark-web search
-- (kind 'search', unit = asset × engine) and the leak-site reader (kind
-- 'leaksite', unit = catalog entry) each visit least-recently-run units first.

CREATE TABLE IF NOT EXISTS darkweb_catalog_entries (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    category        text        NOT NULL,
    name            text        NOT NULL,
    url             text        NOT NULL,
    host            text,
    is_onion        boolean     NOT NULL DEFAULT false,
    status          text        NOT NULL DEFAULT 'UNKNOWN' CHECK (status IN ('ONLINE', 'OFFLINE', 'UNKNOWN')),
    rss_url         text,
    extra           jsonb       NOT NULL DEFAULT '{}'::jsonb,
    guard_rejection text,
    removed         boolean     NOT NULL DEFAULT false,
    source_commit   text,
    first_seen      timestamptz NOT NULL DEFAULT now(),
    last_seen       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (category, url)
);

CREATE INDEX IF NOT EXISTS darkweb_catalog_entries_host ON darkweb_catalog_entries (host) WHERE NOT removed;

CREATE TABLE IF NOT EXISTS darkweb_catalog_state (
    category     text PRIMARY KEY,
    state        text        NOT NULL CHECK (state IN ('ok', 'EMPTY', 'failed')),
    etag         text,
    error        text,
    refreshed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS darkweb_scan_cursor (
    kind        text        NOT NULL,
    unit_key    text        NOT NULL,
    last_run_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, unit_key)
);
