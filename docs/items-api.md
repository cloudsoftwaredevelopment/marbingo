# Item card API

Used by the item card on the web Items page (`client/src/components/ItemCard.jsx`). MANAGER and INVENTORY only.
`GET /api/items` and `GET /api/items/:id` are open to every signed-in role, so keep this data out of them.

## GET /api/items/:id/activity?offset=0

```json
{
  "lastTouch": { "kind": "restock", "change": 50, "at": "…", "by": { "id": 1, "firstName": "Maria", "lastName": "Santos" } },
  "lastOrder": { "at": "…", "store": "Aling Nena Store", "qty": 4, "status": "pending", "source": "phone" },
  "history": [{ "key": "move-12", "at": "…", "kind": "sale", "change": -4, "after": 237, "changes": null, "channel": "field", "store": "Aling Nena Store", "by": { } }],
  "more": true
}
```

- `lastTouch`: the newest of item added, edited, and a stock change made by hand (`restock`, `adjustment`, `truck_load`, `truck_return`). Never a sale.
- `lastOrder`: the newest non-cancelled order, or truck sale to a named store (`source: "truck"`). `null` when there is none. `qty` is in base units.
- `history`: 30 rows a page, newest first. `offset` = rows already shown. It merges `stock_moves`, `item_events` (`kind: "edited"`, with `changes: [{ field, from, to }]`; money in centavos) and, when there was no opening stock, a `created` row.
- `after`: warehouse quantity after that movement, a running total. Truck sales are not here: that stock left the warehouse when it was loaded.
- `channel` / `store` on a sale: `stock_moves` has no link to its sale, so it is matched on item, quantity and exact time. `null` unless exactly one sale fits.
- `by` is `null` when nobody was recorded.

## GET /api/items/:id/sales?range=30d|12w|12m

```json
{ "range": "12w", "buckets": [{ "tick": "Dec 28", "label": "Dec 28, 2026 – Jan 3, 2027", "current": true }],
  "series": [{ "key": "counter", "value": [0], "qty": [0] }] }
```

- Days, weeks from Monday, or calendar months in Manila time (`lib/periods.js` `trendBuckets`), oldest first. The last one is still in progress.
- Always four series, in this order: `counter`, `visit`, `phone`, `truck`. A field sale is `phone` when its order says so, otherwise `visit`.
- `value` is centavos at list price, before order discounts, the same as "Sales by item" in the Sales report. `qty` is in base units.
