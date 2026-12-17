# Visits API (store visit photo evidence)

Company policy: every time a field agent visits a store, they take **at least one photo** of the store and its
products. The Android app enforces it (a store picked in New order opens the **Photos** step; "Log visit" on a store
records a visit without an order). Conventions as in `field-api.md`: ISO-8601 UTC timestamps, errors `{ error, fields? }`,
bearer auth, offline idempotency by device-generated `clientUuid`. "Day" = Manila calendar date.

## Model
- **Visit**: `clientUuid`, agent, store, `startedAt` (device time), `day`, optional `lat`/`lng`/`accuracy` (from the
  first photo's fix), `expectedPhotos` (photos the tablet says it has). Kept forever.
- **VisitPhoto**: `clientUuid`, `takenAt`, optional fix, `width`/`height`/`bytes` after processing. Max **6** per visit.
- **Order ↔ visit**: `orders.visit_client_uuid` (nullable, no FK) — visits and orders sync in separate requests and either
  may arrive first. Older APKs send no link.
- GPS stops (`agent_stops`) are not linked: they are recomputed; the web matches by agent + store + time for display.

## Upload (Android; MANAGER, AGENT)
- `POST /api/visits/batch` — `{ customers?: [CustomerInput], visits: [{ clientUuid, customerClientUuid | customerId,
  startedAt, lat?, lng?, accuracy?, photoCount }] }`, at most 100 visits. New stores are upserted first (same as orders).
  Response (always 200): `{ customers: [{clientUuid, id}], results: [{clientUuid, ok: true, visit: {id}} | {clientUuid, ok: false, error}] }`.
  Replays return the existing visit; a higher `photoCount` raises `expectedPhotos` (never lowers it). Another agent's
  `clientUuid` → `ok: false`. The app only pushes visits that have at least one photo.
- `POST /api/visits/:visitClientUuid/photos` — multipart: file field `photo` (**JPEG**, ≤ 8 MB; the app sends ~1600 px,
  ~250 KB) plus text fields `clientUuid`, `takenAt`, `lat?`, `lng?`, `accuracy?`. One photo per request.
  - 201 `{ photo: {id, clientUuid} }`; replay of the same photo `clientUuid` → 200 with the existing row (file not re-saved).
  - 404 `{ code: "visit_not_found" }` — the visit isn't on the server (yet) or belongs to someone else: push the visit again.
  - 409 `{ code: "photo_limit" }` — the visit already has 6 photos. 400 — bad fields / not a JPEG / unreadable image.
  - The app drops a photo on 400/409/413/415/422, keeps it on 404 (and re-queues the visit), retries on 5xx/offline.

## Review (web; MANAGER, INVENTORY, CASHIER)
- `GET /api/visits?from&to&agentId&customerId&hasOrder=1|0&page` — Manila days, default the last 7 days; 24 per page.
  `{ page, pageSize, total, from, to, visits: [{ id, clientUuid, startedAt, day, receivedAt, lat, lng, accuracy, expectedPhotos,
  photoCount, agent, customer, photos: [Photo], orders: [{id, status, total, orderedAt}] }] }`.
- `GET /api/visits/options` — `{ agents, stores }` that have visits (filter dropdowns).
- `GET /api/visits/:id` — one visit, plus `stop`: the nearest GPS stop that day (±30 min) or null.
- Photo: `{ id, clientUuid, takenAt, lat, lng, accuracy, width, height, deleted, url, thumbUrl }`.

## Files and privacy
- Stored **outside** the public `/uploads`: `PRIVATE_UPLOADS_DIR` (default `server/uploads-private/`),
  `visits/<yyyy>/<mm>/<uuid>.webp` (max 1600 px, q80) + `<uuid>_t.webp` (360 px). EXIF is stripped (GPS lives in the DB).
- `url`/`thumbUrl` are signed links `/api/visits/photos/:id/file?v=full|thumb&exp&sig` (HMAC-SHA256 with a key derived
  from `JWT_SECRET`, valid **1 hour**, `Cache-Control: private`). `<img>` can't send a Bearer token, so the signature is
  the credential; an expired link answers 403 and the web reloads the list once.

## Retention
The nightly job (`server/src/jobs/retention.js`) deletes photo files older than **365 days** (by `takenAt`) and marks
the row (`deleted_at`, `path = null`); the visit and photo rows stay, shown as "Photo removed".

## Phone orders (0.18)
Orders with `source: "phone"` (a store called, texted or messaged the agent) have **no visit** (`visitClientUuid` is never stored) and need **no photos**. Only `source: "visit"` orders (the default) follow the photo policy above. See `docs/field-api.md` → Phone orders.
