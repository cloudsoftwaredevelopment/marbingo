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
- `GET /api/orders?status=&agentId=&customerId=&from=YYYY-MM-DD&to=YYYY-MM-DD` → `{ orders: [Order], counts: { pending, delivered, cancelled } }`. MANAGER and INVENTORY see all orders; AGENT sees only their own. The list is newest first, at most 200. Dates are matched on `orderedAt` in Manila time.
- `GET /api/orders/pending-count` (MANAGER, INVENTORY) → `{ pending }` (for the sidebar badge).
- `GET /api/orders/:id` → `{ order: Order }` (an AGENT only gets their own).
- `POST /api/orders/:id/deliver` (MANAGER, INVENTORY) `{ lines: [ { itemId, qty } ] }`. `qty` is the delivered quantity, 0 ≤ qty ≤ ordered. A line that's left out counts as delivered in full. This runs in one transaction:
  1. a conditional stock decrement per line, returning 409 `Not enough stock for "<name>" (<n> left).` on a shortfall;
  2. it creates a Sale with `channel: field`, `cashierId` = the agent, `customerId`, and lines at the order's `unitPrice`;
  3. it writes StockMoves with `reason: sale`;
  4. it sets `deliveredQty`, `status: delivered`, `deliveredAt`, `deliveredById` and `saleId`.

  If every qty is 0, the request is rejected with 400 "Deliver at least one item, or cancel the order.". If the order is already delivered, it returns 200 with the order unchanged. A cancelled order returns 409. The response is `{ order }`.
- `POST /api/orders/:id/cancel` `{ reason }` (MANAGER or INVENTORY, or the owning AGENT while the order is pending) → `{ order }`. A delivered order returns 409.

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
| customers read | ✅ | ✅ | | ✅ |
| customers create/edit | ✅ | ✅ | | ✅ (edit own) |
| web POST /api/sales | ✅ | | ✅ | ✗ (removed) |
