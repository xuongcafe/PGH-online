# RUNAM Cloudflare migration preview

This directory is an isolated migration target. It is **not production-ready** and must not replace the existing `pgh-online` Worker yet.

## Implemented in this branch

- Worker entry point and static asset binding.
- D1-backed first-admin setup, login/logout, current-session lookup and password change.
- D1-backed user listing, creation, display-name update, enable/disable and password reset.
- D1-backed customer/product list, create, update and admin delete.
- D1-backed global settings and login-copy endpoints.
- Health endpoint.

Unported endpoints deliberately return HTTP 501. Do not point the live app at this preview until every required endpoint is implemented and tested.

## Create an isolated preview database

1. In Cloudflare Dashboard, open **Workers & Pages → D1 SQL Database**.
2. Create a new database named `runam-preview`. Do not select or reuse a database that contains live data.
3. Copy its database ID into `wrangler.toml`, replacing `REPLACE_WITH_NEW_D1_DATABASE_ID`.
4. Apply the migration to that new database only:

   ```sh
   npx wrangler d1 migrations apply runam-preview --remote
   ```

5. Set Worker secrets on the preview Worker:

   ```sh
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put RUNAM_ADMIN_SETUP_KEY
   ```

   Use two different randomly generated values. `SESSION_SECRET` must be at least 32 characters. Never commit either value to GitHub.

6. Install dependencies and run the preview locally:

   ```sh
   npm install
   npx wrangler dev
   ```

## Important deployment boundary

- Keep the current production Worker and its bindings unchanged.
- Deploy this branch only as a separately named preview Worker.
- Do not configure a production custom domain or switch the PWA to this Worker yet.
- Do not import customer, product, user or ticket data until the backup/export and import paths have been tested.
- A D1 schema alone does not migrate the existing MySQL records.

## Remaining work

- Ticket history create/update/delete/list/search/month filtering, sequence allocation and backup/import/export.
- Local catalog import and exact merge behavior.
- Audit listing, share-token rendering/revocation and legacy link compatibility.
- The current frontend's `/api/users/migrate-local` route and all other route variants.
- Regression tests for online/offline sync, duplicate ticket numbers, multiple boxes, print/PDF, QR/share, permissions and Safari PWA.
- Verify the current GitHub `app.js` with the Worker API contract. Do not replace it with the older ZIP copy.
