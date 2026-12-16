-- Whose domain a DOMAIN asset is.
--
-- 'owned' is the operator's own domain, the meaning DOMAIN always had, so every
-- existing row keeps it. 'third_party' is someone else's (a supplier, a
-- partner): breach and dark-web sources still match it, recon never targets it,
-- and a ransomware listing of it is HIGH rather than CRITICAL. Other kinds are
-- always 'owned'; the store enforces that.

ALTER TABLE monitored_assets
    ADD COLUMN IF NOT EXISTS ownership text NOT NULL DEFAULT 'owned'
        CHECK (ownership IN ('owned', 'third_party'));
