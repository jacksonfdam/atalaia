-- The outcome of each breach source's last collection run, one row per source.
--
-- "Nothing unverified is claimed": a source that answered with zero items is
-- EMPTY, not healthy, and one that never answered is failed with its reason.
-- Without this a failure was visible only in the logs. A later run replaces the
-- row; the history lives in the logs and the job state.
CREATE TABLE IF NOT EXISTS breach_source_runs (
    name    text PRIMARY KEY,
    state   text        NOT NULL CHECK (state IN ('ok', 'EMPTY', 'failed')),
    items   integer     NOT NULL DEFAULT 0,
    error   text,
    ran_at  timestamptz NOT NULL DEFAULT now()
);
