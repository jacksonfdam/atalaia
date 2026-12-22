-- Archived hosts and URLs (the Wayback source) are surface items of two more kinds.
-- Both are historical: "seen in the archive", never "live". recon_surface_changes.kind
-- has no CHECK, so only the items constraint widens.
--
-- NOTE: numbered 028 on this branch (027 is the registration migration on the branch
-- it builds on); renumber to the next free number at merge.

ALTER TABLE recon_surface_items DROP CONSTRAINT IF EXISTS recon_surface_items_kind_check;
ALTER TABLE recon_surface_items
    ADD CONSTRAINT recon_surface_items_kind_check
    CHECK (kind IN ('subdomain', 'certificate', 'port', 'service',
                    'registrar', 'nameserver', 'status', 'expiry',
                    'archived_host', 'archived_url'));
