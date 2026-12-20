-- Registration facts as surface items (RDAP): a registrar, each nameserver, each
-- status flag and the expiry date are items of their own, so the existing
-- added/removed history covers a changed nameserver set with no new diff logic.
--
-- `alert_owed` is set on a change row inside the reconcile transaction and cleared
-- only after the alert was sent, so a restart between the two neither loses nor
-- repeats it. `alerted_at` marks an expiry item as already warned about; a renewal
-- is a new value, hence a new item, hence a new warning.
--
-- NOTE: numbered 027 on this branch; renumber to the next free number at merge
-- (the recon-checks migration also uses 027).

ALTER TABLE recon_surface_items DROP CONSTRAINT IF EXISTS recon_surface_items_kind_check;
ALTER TABLE recon_surface_items
    ADD CONSTRAINT recon_surface_items_kind_check
    CHECK (kind IN ('subdomain', 'certificate', 'port', 'service', 'registrar', 'nameserver', 'status', 'expiry'));

ALTER TABLE recon_surface_items ADD COLUMN IF NOT EXISTS alerted_at timestamptz;
ALTER TABLE recon_surface_changes ADD COLUMN IF NOT EXISTS alert_owed boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_recon_surface_changes_owed
    ON recon_surface_changes (id) WHERE alert_owed;
