# RUNAM Cloudflare migration preview

This is an isolated migration target on `cloudflare-migration`. It is **not production-ready** and must not replace the current production Worker or the `main` branch.

## Current preview implementation

The Worker currently contains:

- D1-backed first-admin bootstrap, login/logout, current-session lookup and password change.
- User listing/creation, display-name update, enable/disable and password reset.
- Customer/product list, create, update, delete and local import.
- Global settings and login-copy API.
- Ticket history list/search/month filtering, create/update/delete, local import, backup export and ticket-number sequence handling.
- Audit listing, session cleanup and maintenance endpoint.
- Public share-token lookup/revocation plumbing.

The current `app.js` login screen calls `/api/auth/login`; it does not include a first-admin setup screen. The first Admin must therefore be provisioned once through the protected setup API after the preview database and secrets are configured. Ticket-share creation and exact visual parity with the Manus share page still need work. A successful static check is not proof of a live Cloudflare integration.

## What is still required before anyone can log in

1. Create a **new, empty** D1 database named `runam-preview` in Cloudflare Dashboard → Workers & Pages → D1 SQL Database. Do not reuse production data.
2. Put its database ID in `wrangler.toml`, replacing `REPLACE_WITH_NEW_D1_DATABASE_ID`.
3. Apply the schema to that preview database:
   ```sh
   npx wrangler d1 migrations apply runam-preview --remote
   ```
4. Set two different secrets on the separately named preview Worker:
   ```sh
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put RUNAM_ADMIN_SETUP_KEY
   ```
   Use randomly generated values. `SESSION_SECRET` must be at least 32 characters. Never commit either secret to GitHub.
5. Deploy only this branch as the separately named preview Worker. Do not attach the production custom domain or change the live PWA endpoint.
6. Check `/healthz` and `/api/setup/status`. The latter should report `setupRequired: true` and `setupAvailable: true` before creating the first Admin.
7. Provision the first Admin by sending a POST request to `/api/setup/admin` with JSON fields `key`, `username`, `password`, and optional `email`. Use the exact `RUNAM_ADMIN_SETUP_KEY` secret as `key`; username must be 3–32 permitted characters and password at least 12 characters. Do this only over HTTPS and never share the setup key in chat or commit it.
8. Open the preview Worker URL in the app and log in with that Admin username/password.

## Local preview commands

```sh
npm install
npx wrangler dev
```

## Deployment and data safety boundary

- Keep the current production Worker, its bindings, and `main` unchanged.
- Do not configure a production custom domain or switch the PWA to this Worker.
- Do not import customer, product, user or ticket data until preview login, permissions, backup/export and import have been tested.
- A D1 schema does not migrate existing MySQL records.
- Never use production data for the first preview smoke test.

## Remaining validation before production consideration

- Live Cloudflare D1 integration and browser login/bootstrap test.
- Two-device concurrent ticket edit conflict detection; current update route is last-write-wins.
- Offline queue behavior, duplicate ticket numbers, multi-box editing, print/PDF, QR/share and Safari PWA regression.
- Ticket-share renderer parity and safe share creation flow.
- Full API contract test against the current GitHub `app.js`.
