-- How a resolved breach incident was closed.
--
-- The status lifecycle stays OPEN -> ACKNOWLEDGED -> RESOLVED. Resolving says
-- the exposure was dealt with ('fixed'); dismissing says it was not worth acting
-- on ('dismissed', a false positive or noise), which the Dark Web alerts list
-- keeps apart. NULL while the incident is not resolved, and for incidents
-- resolved before this column existed.
ALTER TABLE breach_incidents
    ADD COLUMN IF NOT EXISTS resolution text CHECK (resolution IN ('fixed', 'dismissed'));
