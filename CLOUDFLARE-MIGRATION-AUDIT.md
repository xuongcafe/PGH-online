# RUNAM Online – Cloudflare migration audit

## Current state

- GitHub default branch: `main` (left unchanged).
- Preparation branch: `cloudflare-migration`.
- Cloudflare account screenshot shows a Worker named `pgh-online` at `pgh-online.runam.workers.dev`, marked **Manually deployed**.
- The Manus ZIP contains a browser app plus an Express server and MySQL persistence layer. It is not a Cloudflare Worker project as-is.

## Compatibility findings

1. The server imports Express, express-session, mysql2 and Node.js modules. These cannot be deployed unchanged as a standard Cloudflare Worker.
2. `server/db.js` requires `DATABASE_URL` and creates MySQL tables for users, customers, products, tickets, shares, sequences, settings, audit records, bootstrap guard and sessions. A Worker migration needs a Cloudflare-compatible database layer (most naturally D1) and a deliberate schema/data migration.
3. `server/auth.js` requires `MANUS_JWT_SECRET`. This is a Manus dependency and must be replaced with a separately managed secret before Manus can be removed. Session behavior also needs to be rewritten for Workers.
4. `app.config.ts` references an image hosted on Manus CDN. The image must be copied into project-owned assets or replaced after confirming the correct logo file.
5. `server/ticket-share.js` still permits a `/manus-storage/` URL. Shared-ticket attachment/logo handling must be migrated and tested.
6. The uploaded ZIP's `public/app.js` is not byte-identical to the current GitHub `app.js`. The current GitHub version must remain authoritative unless differences are reviewed individually.
7. The current client and ZIP backend need a final API contract pass before switching traffic. In particular, the current GitHub client references `/api/users/migrate-local`; that route was not found in the ZIP server route declarations.

## Validation of uploaded ZIP

The ZIP's JavaScript syntax checks passed for `server/index.js`, `server/auth.js`, `server/db.js` and `public/app.js`.

The ZIP's invariant test suite passed: **18 tests, 0 failures**. These tests validate the uploaded ZIP, not a Cloudflare build and not the currently deployed Worker.

## Safe migration sequence

1. Keep `main`, the existing Cloudflare deployment and Manus unchanged while preparing the migration.
2. Implement a Worker entry point and static asset binding; port each Express API route to the Workers Request/Response model.
3. Move MySQL schema and queries to D1 (or confirm another Cloudflare-supported database choice); preserve authorization, transaction/sequence behavior, audit logging and share-token security.
4. Replace Manus session secrets and Manus-hosted assets/storage references with project-owned configuration and Cloudflare bindings.
5. Reconcile the current GitHub `app.js` with the backend API contract without replacing it with the older ZIP copy.
6. Add Worker tests and run online/offline regression tests, including login, Admin/Staff permissions, ticket edits, box handling, printing, share links, import/export and sync.
7. Only after validation, configure the Cloudflare Worker to deploy from the intended GitHub branch and promote the migration to production.

## Important

Do not deploy the Express/MySQL ZIP directly to the existing Worker. Doing so would not create a working backend and could interrupt the current application. No production files, secrets, database records or Manus settings have been changed by this audit.


## Work added to the preparation branch

- `migrations/0001_init.sql`: initial D1 schema corresponding to the MySQL business tables and session table. This is for a new D1 database only; it has not been applied to any database.
- `worker/index.js`: isolated Worker entry point. It serves static assets and health checks. Unported API requests deliberately return HTTP 503 so the preview cannot silently corrupt or lose data.
- `wrangler.toml`: Wrangler configuration for the isolated migration preview. It is not connected to production bindings and is not deployed.

## Remaining before a usable Cloudflare release

- Port every API route from the current GitHub frontend contract and server behavior to Worker-compatible handlers.
- Implement D1 data access, transactions/sequence safety, session signing/expiry, password verification, role checks, audit events and share-token access.
- Reconcile `/api/users/migrate-local` and all other client routes.
- Add tests for the Worker API and static asset routing.
- Configure a separate preview Worker and D1 database, then import a verified backup before any cutover.


## Additional Worker APIs implemented

The isolated Worker now implements these D1-backed endpoints:

- Setup: `GET /api/setup/status`, `POST /api/setup/admin`.
- Authentication: `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/password`.
- User administration: `GET/POST /api/users`, `PUT /api/users/:username`, `PATCH /api/users/:username/status`, `PUT /api/users/:username/password`.
- Catalog: list/create/update/delete customers and products, plus customer suggestions.
- Settings: `GET/PUT /api/settings`, `GET/PUT /api/login-copy`.
- Added a GitHub Actions validation workflow for Worker syntax and D1 schema checks.

These handlers use D1 and a signed HttpOnly session cookie. They require a D1 binding named `DB`, plus Worker secrets `SESSION_SECRET` and `RUNAM_ADMIN_SETUP_KEY`. The migration seeds the initial bootstrap-guard row.

## Not yet complete

Ticket history APIs, number sequencing, import/export/backup, audit listing, share-token pages and all remaining client routes are still unported. In particular, `/api/users/migrate-local` remains unresolved. The preview must not be used by the live frontend yet.


## History and operations APIs added in the next pass

- Ticket history: paginated list, month filter, text search, all tickets, export, create, update by owner/id or unique id, delete by owner/id or unique id, import-local, delete by month, and bulk delete.
- Ticket number preview and sequence-state import.
- Catalog import-local with existing product Fast-code merge behavior.
- Share administration: read active status, preserve the existing disabled create-link response, and revoke active links.
- Admin audit log listing, backup export and expired-session cleanup.
- Added a unique D1 index for ticket numbers.

## Known compatibility gaps and validation boundary

- Public legacy `/api/share/:token` HTML rendering is not ported yet.
- Backup export is ported; there is not yet a complete server backup restore/import endpoint.
- Ticket number allocation uses a unique index and conflict response. It still needs a concurrency/load test before multiple devices use it for production numbering.
- Search currently uses SQLite lower/replace matching and has not yet been verified against every Vietnamese diacritic case.
- The Worker has not been deployed or bound to the Cloudflare production Worker. All work remains on `cloudflare-migration`.


## Follow-up: legacy account import compatibility

- Added `POST /api/users/migrate-local` to match the current GitHub frontend call.
- The legacy client sends account metadata only; it does not send verifiable password hashes. The Worker therefore imports eligible legacy usernames as **disabled Staff accounts** with random undisclosed passwords. An Admin must set a new password and enable each account before it can be used.
- Existing usernames are skipped rather than overwritten. The built-in `admin` account is never replaced.
- This preserves account metadata without inventing credentials or granting legacy role metadata elevated privileges.
- This change is committed only to `cloudflare-migration`; it does not change `main` or deploy anything to Cloudflare.
