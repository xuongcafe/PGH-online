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
