# Marbingo — Dry Goods Back Office

> **Keep this file under 300 lines.** When adding to it, summarise and link to `docs/` (API contracts, detailed notes) instead of pasting detail; trim stale sections rather than appending.

Back-office dashboard for a dry goods shop: sales report, add item, record sale (POS), field orders, stores, profile, admin — plus **Marbingo Field**, a native Android app (`android/`) agents use offline to take orders at stores.
Field orders API contract: `docs/field-api.md` (shared by server, web and Android).
Spec: `HANDOFF.md` (wins over designs). Visual reference: `design/*.dc.html` (design-tool files — never ship).

## Stack
React 18 + Vite 5 (client/) · Express 4 + Prisma 5 + PostgreSQL (server/) · JWT 8h/7d · Multer + sharp → `server/uploads/` · PM2 `marbingo` on :5003.

## Commands
```bash
cd server && npm run dev        # API :5003 (reads server/.env)
cd client && npm run dev        # Vite :5173, proxies /api + /uploads → :5003
cd server && npm test           # periods/buckets/turnover unit tests
cd server && npm run seed       # WIPES and reseeds demo data (120 days of sales)
cd client && npx vite build && pm2 restart marbingo   # deploy
```
After `schema.prisma` changes: `npx prisma migrate dev`.

## Conventions
- Money is **integer centavos** everywhere (DB, API). Client formats with `lib/format.js` (`pesoWhole` reports, `peso` prices).
- Shop timezone **Asia/Manila**; all period/bucket logic lives in `server/src/lib/periods.js` (weeks start Monday). The server resolves presets.
- Every stock change writes a `stock_moves` row; `qty_on_hand` must equal the sum of moves. Turnover = units ÷ ((opening+closing)/2) from the ledger (`lib/turnover.js`); opening/closing = warehouse + truck ledgers (total company stock).
- Errors: `{ error, fields? }`. Helpers in `server/src/lib/http.js` (`idParam` for `:id` routes, `EMAIL_RE`). Image uploads go through `server/src/lib/upload.js` (rejects non JPG/PNG/WEBP with 400).
- Stock decrements use a conditional `updateMany where qtyOnHand gte` — never read-then-write.
- Sessions: `users.token_version` is in every JWT; bump it to revoke sessions (password change, reset, deactivation).
- "Today" chart has `Before 7a` / `After 7p` buckets, shown only when they have sales, so bars always sum to Gross sales.
- Client shows times/dates in Asia/Manila explicitly (`timeZone` option), never browser-local.
- **Pack pricing** (`docs/pricing.md`): items sell retail per base unit (`selling_price`) plus optional packs (`item_packs`: admin-managed `pack_types` like Dozen/Box/Crate/Case/Sack, per-item size + whole-pack price). Every sale/order line is priced by `priceQty` (cheapest mix of packs + loose; DP, ties → fewer loose → fewer packs) and stores its `breakdown`. The engine exists 3× — `server/src/lib/pricing.js` (authoritative), `client/src/lib/pricing.js`, android `core/.../pricing/Pricing.kt` — and **all must pass `docs/pricing-vectors.json`** (`server npm test`, `client npm test`, `:core:testDebugUnitTest`). Change the reference, regenerate vectors, port. Order lines keep a `pricing` snapshot so partial deliveries re-price from order-time prices. Changing an item's packs or a pack type bumps `items.updated_at` so tablets re-sync them.
- **Units** are admin-managed (`units` table, `routes/units.js`, Admin → Units). `items.unit` stores the unit's immutable `code` as plain text (tablets just display it); validation in `lib/units.js`, item create/edit requires an active unit (an item may keep a deactivated one). Client labels/plurals come from `lib/units.js` → `format.js#unitPlural`.
- **Barcodes**: `items.sku` doubles as the barcode. Add/Edit item can **Generate barcode** (`GET /api/items/next-barcode`: next in-store EAN-13 `200` + 9-digit serial + check digit, `server/src/lib/barcode.js`; not reserved, the unique SKU check catches races) and **Print label** (`client/src/lib/barcode.js` + `components/BarcodeLabelDialog.jsx`, JsBarcode SVG printed via a hidden iframe: 50×30 mm label printer or 21-up A4). Valid EAN-13s print as EAN-13, other SKUs as Code 128. Codes are all digits so the POS digits-only scan lookup works.
- **Visit photos** (`docs/visits-api.md`): policy = at least 1 photo per store visit. Android New order has a required **Photos** step (`OrderStep.VISIT`, `ui/visit/`), plus "Log visit" on a store; visits resume within 2 h, max 6 photos. Visits sync in `SyncEngine.pushVisits`, photos upload one per request in `visit/PhotoUploader` (after the sync, from `SyncWorker`). Server stores them **outside** public `/uploads` (`PRIVATE_UPLOADS_DIR`, default `server/uploads-private/`) and serves 1 h signed URLs; files purged after 365 days. Web: `/visits` (MANAGER, INVENTORY, CASHIER), store detail section, map stop link.
- **Stores: one record per shop** (`docs/field-api.md` → Duplicate stores). Agents add stores on the tablet after an "Is it one of these?" check; office staff use web Stores → **Review stores** (new from agents, possible duplicates, "Not the same shop" → `store_distinct_pairs`); a MANAGER merges (`lib/customerMerge.js`: moves orders/visits/sales/stops, sets `mergedIntoId`; every tablet store lookup goes through `storeIdFor`, which follows merges). Matching: `lib/storeMatch.js` + android `core/.../stores/StoreMatch.kt`, both pass `docs/store-match-vectors.json`. Tablets get other agents' orders as sync `storeOrders` (newest 10 per store, 180 days) for store history.
- **Discounts & terms (0.15)** (`docs/field-api.md` → Discounts, terms and payments): agents ask for 5/10/20% off and/or 30/60-day terms per order; a MANAGER approves, lowers or declines (`POST /orders/:id/approval`, logic in `lib/orderTerms.js`); Deliver is refused while `approval = pending`. `orders.total`/`sales.total` are **net** (subtotal − discount), sale lines stay at list price; `discountAmount` lives in all three pricing engines (vectors → `discounts`). Invoices on terms get `sales.due_on` (Manila) and `payments` rows (never deleted, voided by a MANAGER); web `/receivables` (`lib/receivables.js`, `routes/receivables.js`). Truck sales and POS are unchanged.
- **Out-of-stock block (0.17)** (`docs/field-api.md` → Out-of-stock block): MANAGER switch Admin → **Tablet app** (setting `block_out_of_stock`, off by default, sent in sync pull). When on, the app greys items at ≤ 0 ("Out of stock") and caps order quantities at warehouse stock on hand (truck sales keep their own caps); the batch trims new orders to stock on arrival and records `orders.stock_cuts` (all out → saved cancelled). Pending orders don't reserve stock. Logic `lib/stockBlock.js`; bulk count `POST /api/items/stock-count`.
- Roles: MANAGER, INVENTORY, CASHIER, AGENT. Server: `requireRole()`; client mirror: `client/src/lib/roles.js`.
- Styling: tokens in `client/src/styles/tokens.css`, shared classes in `global.css`.
- Branding: the official logo is a static asset in a white rounded tile — web `client/public/logo.png` via `components/BrandMark.jsx` (sidebar, mobile top bar, login; favicons in `client/public/`), Android `res/drawable-nodpi/brand_logo.png` via `BrandLogo()` (sign-in, update-required) plus the launcher icons (white background). The Admin "logo letters" (`shopMark`) now only appear on the Android Settings screen (`ShopMark()`).

## Roles
| | Manager | Inventory | Cashier | Agent |
|---|---|---|---|---|
| Sales report | ✅ | ✅ | | |
| Items list / add / edit (incl. pack prices) | ✅ | ✅ | | |
| Record sale (web POS) | ✅ | | ✅ | |
| Orders: view | all | all | | own (web read-only + Android app) |
| Orders: take (Android app) | ✅ | | | ✅ |
| Orders: deliver / cancel | ✅ | ✅ | | cancel own pending |
| Orders: approve discount / payment terms | ✅ | | | asks (app) |
| Receivables (`/receivables`): record payments | ✅ | ✅ | | |
| Receivables: void a payment | ✅ | | | |
| Stock: add / correct / count (Inventory) | ✅ | ✅ | | |
| Out-of-stock block switch (Admin → Tablet app) | ✅ | | | blocked in app when on |
| Stores | ✅ | ✅ | | ✅ (app; edit own) |
| Top 10 sidebar | turnover + revenue | turnover + revenue | turnover only | turnover only |
| Visits (`/visits`, store photos) | ✅ | ✅ | ✅ | takes them (app) |
| Ecosystem Map (`/map`) | ✅ | | | tracked while signed in |
| Trucks (`/trucks`): view, request load/top-up/return, count | ✅ | ✅ | | |
| Trucks: CRUD, open period (approve beginning inventory), approve transfers, close | ✅ | | | |
| Sell from truck (Android) | ✅ | | | truck agents only |
| Admin (users, categories, units, pack types, shop name + logo letters) | ✅ | | | |

## Demo logins (password `marbingo123`)
maria@ (Manager) · jose@ (Inventory) · ana@ (Cashier) · ramon@ (Agent) — all `@marbingo.test`.

## Field orders (how it works)
Agent takes an order in the app (works offline) → it syncs to `orders` (status `pending`) → staff **Deliver** it on the web `/orders` page (can deliver less than ordered) → only then is stock decremented and a `Sale` (channel `field`, `customer_id`) created, so reports count it on the delivery date. Order lines are priced with pack pricing at order time (snapshot kept for deliveries). Offline idempotency: the device generates `client_uuid` for orders and stores; `POST /api/orders/batch` returns the existing row on replay.

## Android app (`android/`)
Kotlin + Jetpack Compose, same toolchain/patterns as `/var/www/recit/android`. `:core` (no Compose: ApiClient + token refresh, DTOs, Money, EscPos, ReceiptFormatter) and `:app` (Compose UI, Room offline cache/outbox, WorkManager `SyncWorker` → `SyncEngine`, Bluetooth printing, PDF share). UI depends only on `app/.../data/Repositories.kt` interfaces; `ui/preview/Fakes.kt` implements them for tests/previews.
```bash
cd android && source /etc/profile.d/android-sdk.sh
./gradlew :core:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
SCREENSHOT_DIR=/tmp/shots ./gradlew :app:testDebugUnitTest --tests '*ScreenshotTest*'   # render screens headlessly
bash ../scripts/release-apk.sh "what changed"   # publish an OTA update (bump version first)
```
- No emulator on this box: only JVM/Robolectric tests. `LiveServerTest` hits the live server (skips if unreachable) and **creates a real order + store** — reseed afterwards.
- Debug build → `http://marbingo.62-84-181-147.sslip.io/` (cleartext allowed for that host only, `src/debug/res/xml/network_security_config.xml`). Release (`API_BASE_URL` = `https://CHANGE-ME/`) needs the real HTTPS domain and a keystore kept **outside the repo** (`/root/keystores/`).
- Never use destructive Room migrations — any entity change needs a real `Migration` (agents may have queued orders on-device).
- Bump `versionCode`/`versionName` in `app/build.gradle.kts` for each published build; installing over the old APK keeps queued orders.
- **OTA updates** (`app/.../update/`): tablets poll public `GET /api/app/latest` (serves `downloads/latest.json`) on start, after syncs (≤ every 30 min) and from Settings; since 0.16 a newer build **downloads in the background** (`UpdateDownloadWorker`, resumable, size+SHA-256 check) and the banner/required screen shows **Install** → PackageInstaller (queued orders kept). Each call sends the app version (`X-App-Version-*`, `ClientInfo.kt`); the server keeps it per user (`lib/appVersion.js`) → web Admin → Users **Tablet app** column and the map popup. Release: bump version, then `bash scripts/release-apk.sh "notes"` (`--required` makes older versions show a blocking "Update required" screen; sync keeps running). Staging is signed with `/root/keystores/marbingo-staging.keystore` (copy of the old debug key) — **never change or lose it**, or tablets can't update without uninstalling (losing queued orders).
- APKs: `downloads/` served by nginx at `/downloads/` (MIME `application/vnd.android.package-archive`); APKs + `index.html` are gitignored.

- Build types: `debug` (43 MB) and `staging` (R8-minified, debug-signed, same applicationId `ph.marbingo.field.debug` so it upgrades the debug app, ~25 MB — publish this one as `marbingo-field-v<VER>.apk`; smaller APKs pass Play Protect's scan faster). `./gradlew :app:assembleStaging`.
- Room is at **version 9** (`MIGRATION_8_9`: `orders.stockCutsJson`, `sync_meta.blockOutOfStock`; `MIGRATION_7_8`: discount/terms columns on `orders` (`subtotal` backfilled = total, `approval` 'NONE', `invoiceJson` = server invoice); `MIGRATION_6_7`: `store_orders` + `store_order_lines` (other agents' orders, read-only store history), clears `sync_meta.since` once; `MIGRATION_5_6`: `visits` + `visit_photos`, `orders.visitClientUuid`; `MIGRATION_4_5`: `device_events` outbox; `MIGRATION_3_4`: `truck_meta`, `truck_stock`, `truck_sales`, `truck_sale_lines`; `MIGRATION_1_2`: customer lat/lng + `location_points` + `tracking_meta`; `MIGRATION_2_3`: `item_packs`, line breakdowns, items rebuilt without wholesale price, forces one full re-pull), covered by `MigrationTest`.
- Location tracking lives in `app/.../tracking/`: `LocationTrackingService` (foreground, type `location`; high-accuracy fix every ~5 s / 5 m with no OS batching, one a minute when still), `UploadPump` (uploads each fix as soon as it's recorded; offline back-off 5 → 60 s, cut short when the network returns), `TrackingScheduler` (watchdog alarm every 15 min while signed in to revive a killed service; boot/package-replaced receivers), `LocationUploader` (outbox → `POST /api/tracking/points`), onboarding UI in `ui/tracking/`. Needs Google Play services (fused location).
- No manual **Sync now** button (removed in 0.10): sync runs after every save, when the app comes to the front (at most once a minute, `ResumeSyncGate`), every 15 min and when the network returns. Pull down on Home to retry at once.
- **Device log** (`tracking/DeviceMonitor.kt`, contract in `docs/tracking-api.md`): while signed in records power off/on (shutdown broadcast, else boot count + last heartbeat in `PrefsMonitorStore`), app killed, mobile data/airplane/signal/GPS/permission/auto-time changes and fake-GPS fixes (not stored) → `device_events` outbox → `POST /api/tracking/events`. Web `/map` shows "Device alerts now" and a per-agent-day gap bar.

## Trucks (mobile warehouses)
Contract: `docs/truck-api.md`. A **truck agent** = AGENT assigned to an active `Truck` (no user flag); others are booking agents. Warehouse stays `items.qty_on_hand` + `stock_moves` (new reasons `truck_load`/`truck_return`); trucks have their own ledger `truck_stock == SUM(truck_moves)` (seed checks both). Monthly `truck_periods`: draft → **open (MANAGER approves beginning inventory = carry-over + pending loads)** → counting (staff enter count on web) → closed (MANAGER; posts `count_variance` so leftovers carry over, freezes MATCHED/NOT MATCHED report with missing/surplus at retail, creates next draft). Mid-month top-ups/returns need MANAGER approval. Truck sales (`POST /api/truck-sales/batch`, offline, idempotent by `client_uuid`) create `Sale` channel `truck`, decrement truck stock **unconditionally** (offline oversell → `oversold` flag, stock may go negative; deliberate exception) and never touch warehouse moves; sales landing after their period closed post to the current period as `late`. Logic: `server/src/lib/truck.js` (pure, tested) + `lib/truckOps.js` (transactions, used by routes + seed). Web: `/trucks`, `/trucks/:id`. Android: Home truck card, "Sell from truck" (`OrderMode.TRUCK_SALE`), available = server truck stock − unsynced sale lines (never mutated locally), SALES RECEIPT print/PDF.

## Ecosystem Map (tracking)
Contract: `docs/tracking-api.md`. **No work schedule (0.13):** an agent's tablet records GPS whenever the agent is signed in, any day and any hour; only signing out (manager's code) stops it. The old `tracking_schedule` setting is ignored (old apps are sent an all-day schedule). Changing the scope re-asks consent once (0.13 notice). `location_points` are purged after 365 days (`server/src/jobs/retention.js`); `agent_stops` (derived by `lib/tracking.js#detectStops`: ≥3 min within 60 m, matched to a store ≤75 m) are kept. Stops are recomputed per agent-day (debounced after uploads, single-flight, also on read when stale); routes cached in `track_cache`.
- Road snapping: `server/src/lib/osrm.js` calls OSRM at `OSRM_URL` (`/match`); without it the map shows the raw GPS trail (`snapped:false`). OSRM 5.27.1 is **installed** at `/opt/osrm` (built from source by `ops/osrm/install.sh`, which also patches two GCC 13 incompatibilities), serving the Negros + Siquijor map via systemd `osrm-routed` on 127.0.0.1:5010 as the `osrm` system user; `OSRM_URL` is set in `server/.env`. Check: `systemctl status osrm-routed`. Refresh roads monthly: `bash ops/osrm/build-map.sh` (re-downloads Geofabrik PH, re-extracts, chowns to `osrm`, restarts).
- Web page `/map` (MANAGER only): Leaflet + OSM tiles (respect the OSM tile usage policy; switch to a tile provider if usage grows).
- **Live map**: `GET /api/tracking/stream` (SSE, `server/src/lib/liveHub.js`) pushes new points, device events and stop counts to `/map` within seconds (client `lib/liveStream.js` + `pages/map/liveMerge.js`; header badge Live / Reconnecting… / Paused, Follow toggle). The hub is in-process, so **PM2 must stay at one instance**. The map still polls `/live` (60 s while live, 30 s otherwise) and resyncs on every reconnect.
- **Traffic vs real stops** (`lib/stopKind.js`, rebuilt with the stops in `lib/stopRecompute.js`): each stop gets `kind` visit/stop/traffic, a 0–100 `trafficScore` and `reasons` from speed/bearing (app ≥ 0.10 only; older points → low confidence, never traffic). Store match or a visit/photo/order/truck sale during the stop (±90 s) → never traffic. Traffic stops are a grey car on `/map`, left out of stop counts and folded into Travel. Managers correct them (`POST /tracking/stops/:id/label` → `stop_labels`, matched back by time overlap because stops are rebuilt); `stop_places` (~40 m, recounted not incremented) turns past labels into a prior. After the migration run `node scripts/backfill-stop-kinds.js` once.
- **Offline safety (0.11)**: GPS points stay in the tablet outbox until the server answers; sign-out refuses while points are unsent (after a time-limited upload, plus a final flush before the wipe); signing in as a different agent asks before deleting the previous agent's unsent points (`OtherAccountPointsException`); `SyncWorker` also flushes points left in the outbox. The server returns `rejectedReasons`. Battery exemption is a required setup step but never blocks tracking: the agent may continue after trying once, and the tablet logs `battery_restricted`/`battery_ok` (device log kind `battery`, a warning only).
- **Sign-out codes (0.12)**: an AGENT signs out of the tablet app only with a one-time 6-digit code a manager makes on the map (30 min, single use, 5 tries, one active per agent, checked online; only an HMAC is stored: `lib/signOutCode.js`). The server alone writes the session events (`lib/session.js`): `signed_out` (code, or tokens revoked: password changed/reset, deactivated), `signed_in` (the 0.12+ app reports `POST /auth/tablet-session` with `installId` + hashed `ANDROID_ID` once it accepted a sign-in, retried at start/sync; web logins are never logged; AGENT logins from older tablet apps get `426`) and `session_reset` (`data_cleared` / `other_tablet`). `/live` status `signed_out` beats `tracking` for 2 min of final uploads. Never put a secret column on `User`: `publicUser` returns every column but the password hash and `tokenVersion`.

### Handset checklist (can't be tested here)
Out of stock (0.17): web Inventory → **Count stock** (rice 5, sugar 0) → Admin → Tablet app → switch on → tablet syncs → New order: sugar greyed "Out of stock" (tap → message, scan → refused), rice "5 in stock", a 6th rice refused → Repeat last order trims → offline book rice 5, office counts rice 2, reconnect → order shows "Changed for stock 5 → 2" and chip **Stock cut**.
Discounts & terms (0.15): offline, New order → Review → **10%** + **30 days** → "Needs a manager's approval…" → Save → slip says "Asked: 10% off, 30 days (waiting for approval)" → reconnect → web Orders → **Needs approval** shows it; Deliver is greyed → manager picks 5% → after sync the tablet shows **Approved**, the note and the 5% total → deliver on the web → tablet shows **Due <date>** → web Receivables: record part payment, then the rest → tablet shows **Paid** → print the slip (Subtotal / Discount / Payment rows on 58 mm) and share the PDF.
Stores (0.14): two agents, one store → agent A orders → after B syncs, B's store page shows it "by A" → stand at a pinned store: New order lists it under **Nearby** with its distance → search "nena bantayan" (two words, any order) → Add store "Aling Nena" again → **Is it one of these?** offers the existing one → **Repeat last order** fills the cart at today's prices (photo still required) → merge two stores on web Stores → after sync the tablet shows one store with both histories.
Live map (0.10): open web `/map` (header shows **● Live**) → walk with the tablet outdoors: the marker moves within ~5–10 s and the selected agent's trail grows → screen off for 5 min, still moving → airplane mode for a minute, then reconnect: the queued points arrive at once → Home and Settings have no Sync button (pull down on Home to refresh) → note the battery drain over a day.
Offline (0.11): mobile data off for 20 min with two stops, then on → points and stops appear within ~1 min → data off for an hour in the evening → points arrive within ~15 min of reconnecting → sign out with data off → refused ("location points haven't been sent") → skip "Allow background activity" → web Device log shows "Battery saver may pause tracking"; on Xiaomi/Oppo/Vivo/Samsung "Open auto-start settings" opens the brand screen.

Always on (0.13): update from 0.12 → new consent notice once → accept → on Sunday or at 21:00 the map shows the agent **Tracking** → sign out with a manager code → points stop, map shows **Signed out** → note overnight battery drain.
Sign-out (0.12): Settings → Sign out → code dialog → wrong code twice → "3 tries left" → manager makes a code on the map → right code → signed out, map shows "Signed out · code from <manager>" → sign in again → map back to Live → Clear storage in Android settings and sign in → Device log shows "Signed in again without a sign-out code" → data off → Sign out with a fresh code → "needs a connection", still signed in.
Visit photos (0.9): pick a store → Photos step blocks items until a photo → Take photo (allow camera; deny then allow via Settings) → several shots, Done → airplane mode, take an order → reconnect: visit + photos appear on web `/visits`, local files gone → kill the app mid-upload (no duplicates) → GPS off (photo still saved, no GPS) → 7th photo refused → same store again within 2 h skips the Photos step → sign-out blocked while photos wait.
Tracking: setup flow ("Allow all the time", notifications, battery exemption + brand tips) → the notification shows and the live marker/route appear on web `/map` at any hour, Sunday included → signing out (manager code) stops tracking → airplane mode then reconnect (points upload) → reboot (tracking resumes) → turn GPS off (red banner) → "Set location here" on a store shows the pin on the web. Upgrade 0.1 → 0.2 keeps queued orders (Room migration).
Device log (0.7): while signed in toggle mobile data, airplane mode, GPS → each shows on web `/map` Device log after reconnect; hold power → Restart (exact power-off) and pull battery/let it die (estimated); Settings → Apps → Force stop then reopen after > 3 min (App stopped); a fake-GPS app (Developer options → mock location app) shows "Fake GPS".
Orders:
Sign in online → airplane mode → add a store + take an order (scan a barcode with the camera) → order shows "Waiting to sync" → reconnect → it syncs and appears on web `/orders` → deliver it on the web → app shows Delivered after sync. Also: Bluetooth printer pick + test print + print slip (58mm ESC/POS), Share PDF via Messenger/Viber, sign-out blocked while orders are unsynced.

## Deploy
Temporary test host: `marbingo.62-84-181-147.sslip.io` (nginx site enabled, HTTP only). For production: put the real domain in `/etc/nginx/sites-available/marbingo`, reload, `certbot --nginx -d DOMAIN`, and update the Android release `API_BASE_URL`.

## Not built yet (HANDOFF §9)
Stock-history view. (Restock / correct count / bulk **Count stock** on Inventory exist since 0.17.)
