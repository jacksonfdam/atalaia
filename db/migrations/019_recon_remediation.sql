-- How to fix an exposure a dork finds, written once per template and shown beside
-- the checklist entry, the catalog row and every finding and alert that template
-- produces. Plain text, nullable so a template an operator adds by hand is not
-- forced to carry one.
ALTER TABLE dork_templates ADD COLUMN IF NOT EXISTS remediation text;
