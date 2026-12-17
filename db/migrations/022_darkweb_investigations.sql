-- On-demand dark-web investigations.
--
-- One row per run: the operator's query and preset, the refined query, how
-- each engine answered, the result list (address, title, engine, catalog
-- label), what the model chose to read, the report and pivot queries, and any
-- follow-up questions with their answers. The pages that were read are never
-- stored: they are held in memory for the summary and dropped.
CREATE TABLE IF NOT EXISTS darkweb_investigations (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    query               text        NOT NULL,
    preset              text        NOT NULL,
    custom_instructions text,
    status              text        NOT NULL DEFAULT 'queued' CHECK (status IN (
                            'queued', 'running', 'ok', 'no_results', 'engines_unreachable',
                            'nothing_relevant', 'nothing_readable', 'no_model', 'failed')),
    refined_query       text,
    engine_stats        jsonb       NOT NULL DEFAULT '[]'::jsonb,
    results             jsonb       NOT NULL DEFAULT '[]'::jsonb,
    selected            jsonb       NOT NULL DEFAULT '[]'::jsonb,
    report_md           text,
    pivots              jsonb       NOT NULL DEFAULT '[]'::jsonb,
    followups           jsonb       NOT NULL DEFAULT '[]'::jsonb,
    model               text,
    created_by          text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    started_at          timestamptz,
    finished_at         timestamptz,
    error               text,
    deleted_at          timestamptz
);

CREATE INDEX IF NOT EXISTS darkweb_investigations_recent ON darkweb_investigations (created_at DESC) WHERE deleted_at IS NULL;
