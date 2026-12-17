# Field orders API (contract)

Shared by the backend, the web dashboard and the Android app. All money is **integer centavos**. All timestamps are ISO-8601 UTC strings. Errors are `{ error, fields? }` with 400/401/403/404/409. Auth is `Authorization: Bearer <accessToken>` (see `POST /api/auth/login`, `POST /api/auth/refresh {refreshToken}` → `{accessToken, refreshToken}`).

## Shapes

```jsonc
// Item (sync/pull)
{ "id": 1, "name": "Jasmine rice, 1 kg", "sku": "4800016000017", "unit": "pc",
  "categoryId": 1, "category": "Rice & grains",
  "sellingPrice": 6200,                           // retail per base unit
  "packs": [ { "id": 3, "packTypeId": 5, "name": "Sack", "size": 50, "price": 290000 } ],   // see docs/pricing.md
  "qtyOnHand": 594, "imageUrl": "/uploads/items/x.webp", "updatedAt": "…" }

// Customer (store)
{ "id": 3, "clientUuid": "6f1c…", "name": "Aling Nena Store", "ownerName": "Nena Bautista",
  "phone": "0917…", "address": "Brgy. Bantayan, Dumaguete City", "notes": null, "active": true,
  "mergedIntoId": null,                  // id of the store it was merged into (then active is false)
  "createdAt": "…", "updatedAt": "…" }

// Order
{ "id": 12, "clientUuid": "a9b2…", "status": "pending",          // pending | delivered | cancelled
  "customer": { "id": 3, "clientUuid": "6f1c…", "name": "Aling Nena Store" },
  "agent": { "id": 4, "firstName": "Ramon", "lastName": "Dela Cruz" },
  "orderedAt": "…", "syncedAt": "…", "updatedAt": "…",
  "deliveredAt": null, "deliveredBy": null,                    // {id, firstName, lastName} when delivered
  "cancelledReason": null, "notes": "Deliver Thursday", "total": 112000, "saleId": null,
  "lines": [ { "itemId": 1, "name": "Jasmine rice, 1 kg", "unit": "pc",
               "qty": 20, "unitPrice": 5600, "lineTotal": 112000, "deliveredQty": null } ] }
```

## Sync (Android)

`GET /api/sync/pull?since=<ISO>` (AGENT, MANAGER). `since` is optional. Without it, the response is everything.
```jsonc
{ "serverTime": "…",                 // pass back as `since` next time
  "items": [Item], "categories": [{ "id", "name" }],
  "customers": [Customer],           // active and inactive, changed since `since`
  "orders": [Order],                 // the caller's own orders changed since `since` (MANAGER: all)
  "storeOrders": [StoreOrder],       // AGENT only (MANAGER: []): other agents' orders, store history (0.14+)
  "truck": Truck | null }            // AGENT assigned to an active truck, else null — see docs/truck-api.md

// StoreOrder: another agent's order, read-only on the tablet. Only the newest 10 per store from the last
// 180 days are sent (and changed since `since`); the tablet prunes to the same limits.
{ "id": 40, "clientUuid": "…", "status": "delivered",
  "customer": { "id": 3, "clientUuid": "6f1c…", "name": "Aling Nena Store" },
  "agent": { "id": 9, "firstName": "Lito", "lastName": "Cruz" },
  "orderedAt": "…", "deliveredAt": "…", "updatedAt": "…", "total": 112000,
  "lines": [ { "itemId": 1, "name": "Jasmine rice, 1 kg", "unit": "pc", "qty": 20, "deliveredQty": 20, "lineTotal": 112000 } ] }
```
Rows are those with `updatedAt > since`. Categories are always returned in full. `truck` (`{id, name, plate, driverName, period, stock:[{itemId, qty}]}`) is sent in full on every pull. Truck agents also sell from the truck via `POST /api/truck-sales/batch` — contract in `docs/truck-api.md`.

## Customers

- `GET /api/customers?q=` (any authenticated user except CASHIER) → `[Customer & { orderCount, totalDelivered }]`, active only unless `?all=1`, sorted by name.
- `GET /api/customers/:id` → `{ customer: Customer, orders: [Order], totals: { orderCount, pendingCount, totalDelivered } }`.
- `POST /api/customers` (AGENT, MANAGER, INVENTORY) `{clientUuid?, name, ownerName?, phone?, address?, notes?}`. This is an idempotent upsert: if `clientUuid` already exists, the response is the existing customer with 200. Otherwise the server creates one and returns 201 `{ customer }`. `name` is required (`fields.name: "Enter the store name."`).
- `PUT /api/customers/:id` (MANAGER, INVENTORY, or the AGENT who created it) with partial fields plus `active` → `{ customer }`. A merged store can't be made active again (400).
- `GET /api/customers/:id` also returns `mergedInto` (`{id, name, at, by}` or null) and, for MANAGER/INVENTORY, `matches`: up to 5 possible duplicates `[{ customer, name: 'same'|'similar'|null, phone, distanceM }]`.

### Duplicate stores (0.14)
Matching rules live in `server/src/lib/storeMatch.js` and the tablet's `core/.../stores/StoreMatch.kt`; both pass `docs/store-match-vectors.json`. A **similar name** ignores case, accents, punctuation, possessive *'s*, word order, one typo in longer words and filler words (store, sari-sari, tindahan, aling, mang…); a **same phone** compares the last 10 digits. The tablet also offers stores pinned within 75 m before saving a new one.
- `GET /api/customers/review?days=14` (MANAGER, INVENTORY) → `{ days, newStores: [Customer & {createdBy, matchCount}], duplicates: [{a, b, name, phone, distanceM}], duplicateCount }`. Pairs need a similar name or the same phone (closeness alone is not enough); pairs marked as different shops are left out.
- `POST /api/customers/:id/distinct` (MANAGER, INVENTORY) `{ otherId }` → `{ ok }`: "not the same shop", stored in `store_distinct_pairs`.
- `POST /api/customers/:id/merge` (MANAGER) `{ intoId }` → `{ customer: kept, moved: {orders, visits, sales, stops} }`. One transaction (`lib/customerMerge.js`): orders (with `updatedAt` bumped so tablets re-pull them), visits, sales and GPS stops move to the kept store; it gets the duplicate's details it is missing; the duplicate becomes inactive with `mergedIntoId`. Orders, visits and truck sales that tablets still send for the duplicate land on the kept store. Running it again for the same pair moves anything that arrived meanwhile.

## Orders

- `POST /api/orders/batch` (AGENT, MANAGER)
  ```jsonc
  { "customers": [ {clientUuid, name, ownerName?, phone?, address?, notes?} ],   // optional, upserted first
    "orders": [ { "clientUuid": "a9b2…", "customerClientUuid": "6f1c…",       // or "customerId": 3
                  "orderedAt": "…", "notes": null,
                  "visitClientUuid": "c41d…",   // optional: the store visit (photos) it was taken during
                  "lines": [ { "itemId": 1, "qty": 20 } ] } ] }
  ```
  Orders echo `visitClientUuid` (null for older apps). Visits and their photos: `docs/visits-api.md`.
  → 200
  ```jsonc
  { "customers": [ { "clientUuid", "id" } ],
    "results": [ { "clientUuid": "a9b2…", "ok": true, "order": Order }
               | { "clientUuid": "…", "ok": false, "error": "Unknown item 99." } ] }
  ```
  Each order is processed on its own. If an order with the same `clientUuid` exists, the response is that order (`ok: true`) and nothing is duplicated. Lines are priced by the server with the pack pricing rule (docs/pricing.md), with a per-line pricing snapshot. Duplicate items are merged. Each `qty` must be an integer ≥ 1. The batch holds at most 100 orders. The agent is `req.user`.
- `GET /api/orders?status=&approval=pending&agentId=&customerId=&from=YYYY-MM-DD&to=YYYY-MM-DD` → `{ orders: [Order], counts: { pending, delivered, cancelled, approvals } }` (`approval=pending` lists pending orders whose request a manager hasn't decided; it overrides `status`). MANAGER and INVENTORY see all orders; AGENT sees only their own. The list is newest first, at most 200. Dates are matched on `orderedAt` in Manila time.
- `GET /api/orders/pending-count` (MANAGER, INVENTORY) → `{ pending, approvals }` (for the sidebar badge; approvals are pending orders too).
- `GET /api/orders/:id` → `{ order: Order, storeBalance? }` (an AGENT only gets their own; office staff also get the store's `{ balanceDue, overdueAmount, overdueCount, openCount }`).
- `POST /api/orders/:id/deliver` (MANAGER, INVENTORY) `{ lines: [ { itemId, qty } ] }`. `qty` is the delivered quantity, 0 ≤ qty ≤ ordered. A line that's left out counts as delivered in full. This runs in one transaction:
  1. a conditional stock decrement per line, returning 409 `Not enough stock for "<name>" (<n> left).` on a shortfall;
  2. it creates a Sale with `channel: field`, `cashierId` = the agent, `customerId`, and lines at the order's `unitPrice`;
  3. it writes StockMoves with `reason: sale`;
  4. it sets `deliveredQty`, `status: delivered`, `deliveredAt`, `deliveredById` and `saleId`.

  If every qty is 0, the request is rejected with 400 "Deliver at least one item, or cancel the order.". If the order is already delivered, it returns 200 with the order unchanged. A cancelled order returns 409, and so does an order whose `approval` is `pending` ("Waiting for a manager to approve the discount or payment terms."). The response is `{ order }`. The Sale gets the order's granted discount (on the **delivered** subtotal) and terms; see below.
- `POST /api/orders/:id/cancel` `{ reason }` (MANAGER or INVENTORY, or the owning AGENT while the order is pending) → `{ order }`. A delivered order returns 409.

## Discounts, terms and payments (0.15)

An agent may ask for an order **discount** of 5, 10 or 20% and/or **payment terms** of 30 or 60 days; only a MANAGER grants them. Orders only: truck sales and web POS are unchanged (paid on the spot, no discount).

- **Batch:** each order may carry `discountRequested` (5|10|20) and `termsRequested` (30|60); null/0/absent = not asked (0.14 apps send neither). Another value fails that order (`ok: false`). Asked by an AGENT → `approval: "pending"`; asked by a MANAGER → `approved` as asked at once; nothing asked → `none`.
- **Order fields:** `subtotal` (lines at pack prices), `discountRequested`, `termsRequested`, `discountPct`, `discount`, `termsDays` (granted; null/0 until approved), `total` = subtotal − discount, `approval` (`none|pending|approved|declined`), `approvalNote`, `approvedBy`, `approvedAt`, and `invoice` once delivered:
  `{ subtotal, discountPct, discount, total, termsDays, dueOn: "YYYY-MM-DD", status: "cash|due|partial|overdue|paid", paid, balance, daysOverdue }`. Cash invoices are `status: "cash"`, `balance: 0`.
- **Money:** `discount = floor((subtotal × pct + 50) / 100)` (half up, centavos), the same in server/client `pricing.js` and android `Pricing.kt`, all tested by `docs/pricing-vectors.json` → `discounts`. On delivery it applies to the delivered subtotal; `SaleLine.lineTotal` stays at list price; `Sale.total` is net.
- **Due date:** `dueOn` = delivery day in Manila + `termsDays`. Overdue when today (Manila) > `dueOn` and balance > 0.
- `POST /api/orders/:id/approval` (MANAGER) `{ discountPct: 0|5|10|20, termsDays: 0|30|60, note? }` → `{ order }`. Each value ≤ what was asked (400 otherwise; 400 when nothing was asked). All zero = `declined` (full price, on delivery). Allowed again while the order is pending (changes the decision); 409 once delivered or cancelled. Bumps `updatedAt` so tablets re-pull.
- `GET /api/receivables?status=overdue|due|unpaid|paid&customerId=&agentId=` (MANAGER, INVENTORY) → `{ status, invoices: [Invoice], counts: { overdue, due, unpaid, paid }, totals: { balanceDue, overdueAmount } }`. `due` = not overdue and due within 7 days. Invoice = order invoice fields + `saleId, orderId, customer, agent, deliveredAt, daysLeft, payments: [{ id, amount, paidOn, method, reference, note, receivedBy, createdAt, voidedAt, voidedBy, voidReason }]`.
- `GET /api/receivables/summary` (MANAGER, INVENTORY) → `{ overdueCount, overdueAmount }` (sidebar badge). `GET /api/receivables/:saleId` → `{ invoice }`.
- `POST /api/receivables/:saleId/payments` (MANAGER, INVENTORY) `{ amount (centavos, ≥ 1, ≤ balance), paidOn?: "YYYY-MM-DD" (default today, not future), method?: cash|check|bank|ewallet|other, reference?, note? }` → `{ invoice }`. Locks the sale row; 400 with `fields` on bad input; 409 when already paid. Bumps the order's `updatedAt`.
- `POST /api/receivables/payments/:id/void` (MANAGER) `{ reason }` → `{ invoice }`. Never deletes; a voided payment no longer counts. 409 if already voided.
- `GET /api/customers/:id` → `totals` also has `balanceDue, overdueAmount, overdueCount, openCount` for office staff. `GET /api/reports/sales` → `totals.discounts`.

## App version and updates (0.16)

- **Every API call** from the app (0.16+) carries `X-App-Version-Code: 16`, `X-App-Version-Name: 0.16-staging`,
  `X-App-Device: Samsung SM-T225, Android 13` and `User-Agent: MarbingoField/0.16-staging (16; Samsung SM-T225, Android 13)`
  (printable ASCII only, `core/.../net/ClientInfo.kt`).
- `authenticate()` keeps the latest on the user (`users.app_version_code/_name`, `app_device`, `app_seen_at`; at most one write
  per user every 10 min unless the build or tablet changed; `server/src/lib/appVersion.js`). Users come back with
  `appVersionCode, appVersionName, appDevice, appSeenAt` (Admin → Users **Tablet app** column, compared with
  `GET /api/app/latest`), and `/api/tracking/live` rows with `app`.
- Updates: the app checks `GET /api/app/latest` on start, after each sync (≤ every 30 min) and from Settings. When a newer build
  is offered it **downloads it in the background** (`UpdateDownloadWorker`, any network, resumes with `Range`, verifies size +
  SHA-256), then the banner or the "Update required" screen shows **Install** (one tap). With
  `UPDATE_PACKAGES_WITHOUT_USER_ACTION`, Android 12+ may skip its own prompt once the app has updated itself.

## Items (changes)

`POST/PUT /api/items` accept `packs` (see docs/pricing.md). The old `wholesale` field is gone.

## Reports (changes)

`GET /api/reports/sales` also returns `stores: [{ id, name, orders, revenue }]`. These are field sales in the range grouped by `customerId`, sorted by revenue descending.

## Roles

| | Manager | Inventory | Cashier | Agent |
|---|---|---|---|---|
| sync/pull, orders/batch | ✅ | | | ✅ |
| truck-sales/batch | ✅ (with `truckId`) | | | ✅ (own truck) |
| list/view orders | all | all | | own |
| deliver / cancel | ✅ | ✅ | | cancel own pending |
| ask discount / terms (batch) | ✅ (auto-approved) | | | ✅ |
| approve discount / terms | ✅ | | | |
| receivables, record payment | ✅ | ✅ | | |
| void payment | ✅ | | | |
| customers read | ✅ | ✅ | | ✅ |
| customers create/edit | ✅ | ✅ | | ✅ (edit own) |
| web POST /api/sales | ✅ | | ✅ | ✗ (removed) |
| phone order (batch, `source: phone`) | ✅ | | | ✅ |
| book an order on the web (`POST /api/orders`) | ✅ | ✅ | | |

## Out-of-stock block (0.17)

- **Switch:** setting `block_out_of_stock` (off by default). `GET /api/settings` and `PUT /api/settings` return `blockOutOfStock: boolean`. `PUT /api/settings/out-of-stock` (Manager) takes `{ "block": true|false }` (must be a boolean, else 400 with `fields.block`) and returns the settings.
- **Sync pull** has a top-level `blockOutOfStock: boolean`. When true the tablet greys out items with `qtyOnHand <= 0` ("Out of stock") and caps quantities at `qtyOnHand`.
- **Batch trimming** (`POST /api/orders/batch`, flag on, new order, no `cancelReason`): each line is capped at `max(qtyOnHand, 0)` (base units); lines left at 0 are dropped; subtotal/total/terms use the kept lines. Replays return the stored order unchanged. Truck sales are not affected.
- **All out:** if no line survives, the order is still saved (`ok: true`) with `status: "cancelled"` and `cancelledReason: "Out of stock: none of the items were in stock when this order reached the office."`. Its lines stay as requested.
- **`stockCuts`** on every order (web and sync): `null`, or `[{ "itemId": 1, "name": "Item", "unit": "pc", "requested": 10, "accepted": 4 }]` (`accepted` 0 = line removed).
- **Bulk count:** `POST /api/items/stock-count` (Manager, Inventory) body `{ "counts": [{ "itemId": 1, "qty": 24 }] }` (1–1000 unique items, `qty` = counted on hand, integer ≥ 0). Items whose qty differs are set and get an `adjustment` stock move, all in one transaction. Returns `{ "changed": n, "items": [ ...changed items ] }`; 400 for bad input or unknown item, 409 if stock changed meanwhile.

## Phone orders (0.18)

A store calls, texts or messages to order. The agent books it in the app without a visit (no photos), or office staff book it on the website for an agent. Phone orders are **labelled, never blocked**: they deliver like any order, and discount/terms approval, the out-of-stock block and stock trimming apply as usual.

- **Order fields** (every Order on the web and in the sync pull; `storeOrders` get `source` only):
  `source: "visit" | "phone"` (default `visit`; all older orders), `contactName: string | null` (who ordered), `contactVia: "call" | "text" | "viber" | "messenger" | null`, `bookedBy: { id, firstName, lastName } | null` (set when office staff booked it on the website; `agent` is then the agent it was booked for).
- **Batch** (`POST /api/orders/batch`): an order may carry `"source": "phone"`, `"contactName"` (trimmed, 1–80 chars, required) and `"contactVia"` (one of the four, required). Bad or missing values fail that order (`ok: false`, e.g. `"Say who ordered."`, `"Pick how they ordered: call, text, Viber or Messenger."`). Phone orders store no `visitClientUuid` (ignored if sent). No `source` (apps ≤ 0.17) = `visit`; `contactName`/`contactVia` are ignored for visit orders.
- **Book on the website:** `POST /api/orders` (MANAGER, INVENTORY)
  ```jsonc
  { "clientUuid": "…",            // made by the browser; a repeat returns the same order (200), never a duplicate
    "customerId": 3, "agentId": 6,  // an active AGENT, or the booking user themselves ("Office (me)")
    "contactName": "Maria", "contactVia": "viber",
    "lines": [ { "itemId": 1, "qty": 20 } ], "notes": null,
    "discountRequested": 10, "termsRequested": 30 }   // optional; a MANAGER's are approved at once, an INVENTORY user's wait (approval: pending)
  ```
  → 201 `{ order }` (200 on a repeat). 400 `{ error, fields }` for a bad store (unknown, inactive or merged → use the kept store), agent, contact, lines or terms; the same line rules, pricing and stock trimming as the batch. `orderedAt` = now, `source = phone`, `bookedById` = the user.
- **Booking form help:** `GET /api/orders/book-options?customerId=3` (MANAGER, INVENTORY) → `{ agents: [{ id, name }], defaultAgentId: 6 | null }` — active AGENTs A–Z; the default is the agent of the store's latest order or visit (null if none).
- **List filter:** `GET /api/orders?source=phone|visit` (combines with the other filters).
- **Where the agent was:** `GET /api/orders/:id` adds `where` for phone orders booked on the tablet, for office staff only: `{ at, distanceM, atStore }` from the agent's tracked point nearest `orderedAt` within ±10 min (`atStore` = within 75 m of the store's pin), or `null` (no point, or the store has no pin). Office-booked orders and visit orders get `where: null`.
- **Map:** phone orders don't count as proof that a GPS stop was a real stop (`lib/stopRecompute.js` only uses visit orders), so an order taken in traffic leaves the stop as traffic.
- **Tablet sync:** an order the office booked for an agent arrives on that agent's tablet in the normal pull (it is theirs: `agentId`), with `bookedBy` set; the tablet shows it like its own.

