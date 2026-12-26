# Run-logging Worker

Stores finished nights from players who opted in to sharing (see `docs/DATA.md`).
Cloudflare Workers + D1, both on the free tier.

## One-time setup (needs your own Cloudflare account)

```bash
cd worker
npx wrangler login
npx wrangler d1 create lanternfall-runs          # copy the database_id into wrangler.toml
npx wrangler d1 execute lanternfall-runs --remote --file=schema.sql
# only for a database created before Phase 6.2b (run records v3):
# npx wrangler d1 execute lanternfall-runs --remote --file=migrations/0002_shade_brain.sql
# set ALLOWED_ORIGIN in wrangler.toml to your Pages URL, e.g. https://lanternfall.pages.dev
npx wrangler deploy
```

Then set `NEXT_PUBLIC_RUNS_ENDPOINT` to the Worker URL in the Pages project's
environment variables and redeploy the site. Without that variable the game never sends anything.

Also add a Cloudflare rate-limiting rule on `/runs` (WAF → Rate limiting rules) as a second line of defence.

## What it checks

- `Origin` must equal `ALLOWED_ORIGIN`; body at most 8 KB; JSON only.
- `validateRunRecord` (shared with the web app): exact fields, spec version, a full 900-tick night, known brain id, score bounds, UUID anon id.
- At most 60 runs per anonymous id per 24 h; exact duplicates are ignored.

It does **not** trust the scores. Before any run is used for training (the Week 6 behaviour-cloning data pipeline), it is re-simulated
offline with `replayRunRecord`, and runs whose agent actions or scores don't match are dropped.

## Tests and typecheck

The handler is tested from the web app's Vitest suite (`apps/web/lib/runs/worker.test.ts`) with a fake D1.
`apps/web/node_modules/.bin/tsc -p worker` typechecks this folder with the web app's TypeScript; nothing extra to install.
