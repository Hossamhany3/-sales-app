# Sync Server Deploy (Cloudflare Worker + D1)

## Prereqs
- Cloudflare account + Wrangler CLI authenticated (`wrangler login`)
- From this folder: `sync-server/`

## 1) Create D1 database (first time)
```powershell
cd "C:\Users\TECH FAZ\Desktop\New folder (6)\sync-server"
wrangler d1 create sales-manager-sync
```
Copy the returned `database_id` into `wrangler.toml` (`database_id = "..."`).

## 2) Apply schema
```powershell
wrangler d1 execute sales-manager-sync --remote --file=schema.sql
```
For local dev D1 emulation: `wrangler d1 execute sales-manager-sync --local --file=schema.sql`

## 3) Deploy worker
```powershell
wrangler deploy
```
Wrangler will print the Worker URL, e.g. `https://sales-manager-sync.<subdomain>.workers.dev`.

## 4) Verify
```powershell
curl https://<YOUR-WORKER-URL>/api/health
```
Expected: `{"ok":true,"db":true,...}`

Dashboard: `https://<YOUR-WORKER-URL>/dashboard`

## 5) Configure app
In the app Sync settings on each device, set Sync URL to the deployed Worker URL and pair devices. First paired device becomes admin.

## Notes
- `worker.js` expects D1 binding `DB` (see `wrangler.toml`).
- Worker also runs idempotent schema bootstrap/migrations on requests, but applying `schema.sql` explicitly is recommended.
- Local Node test server (non-Cloudflare): `node --experimental-sqlite server.js` (listens on :8787).
- JS sync from WebView blocks `http://` URLs due CSP `connect-src 'self' https:`; use HTTPS Worker URL in production. Native background sync uses HttpURLConnection and is not subject to WebView CSP.
