-- Run records v3 (Phase 6.2b) name the Shade brain. For a database created from an older schema.sql:
--   npx wrangler d1 execute lanternfall-runs --remote --file=migrations/0002_shade_brain.sql
-- Rows from v1/v2 records keep NULL here: those nights used the scripted Shades.
ALTER TABLE runs ADD COLUMN shade_brain TEXT;
