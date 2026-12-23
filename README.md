# TextileOne backend on MongoDB (Mongoose)

Same API, rules and screens as `../server` (PostgreSQL). The web app in `../web` works with either backend unchanged.

## Run
1. Edit `.env` (`MONGODB_URI`, `MONGODB_DB`, `ADMIN_PASSWORD`). Settings are read from `.env` by `npm start`.
2. `npm ci && npm run build && npm start` and open http://localhost:8080 (build the web app first: `cd ../web && npm ci && npm run build`).
3. Sign in as `ADMIN_USERNAME` with `ADMIN_PASSWORD`. Set `SEED_DEMO=true` before the first start for sample data (sample users use `DEMO_PASSWORD`).

## Notes
- Collections and indexes are created at start-up from `src/db.ts`. There is no SQL and no migration step.
- Every row keeps a numeric `id`, so the web app and API responses match the SQL version.
- Atlas (or any replica set) gives all-or-nothing transactions. On a single local `mongod`, transactions are switched off with a warning.
- Writes are processed one at a time in each server process, so two people issuing the same material cannot overdraw it. Run one instance, or accept that rule only per instance.
- Lists and views are built in memory from the collections. Fine for a mill's daily volume; move heavy ones to aggregation pipelines if they grow to hundreds of thousands of rows.
- `npm test` starts a throw-away in-memory MongoDB and runs the full BOM journey over HTTP.
