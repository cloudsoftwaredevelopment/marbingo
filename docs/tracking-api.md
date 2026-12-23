# Ecosystem Map / tracking API (contract)

Shared by the backend, the web Ecosystem Map and the Android app. Coordinates are WGS84 decimal degrees. Timestamps are ISO-8601 UTC. "Day" means a Manila calendar date `YYYY-MM-DD`. Errors are `{ error, fields? }`.

## No work schedule (0.13)

Tracking does not use a schedule. An agent who is signed in to the tablet app is tracked at any time, on any day; only signing out (a manager's sign-out code) stops it. The old `tracking_schedule` / `tracking_schedule_history` settings rows are ignored.
- `GET /api/settings/tracking-schedule` and `GET /api/sync/pull` (`trackingSchedule`) still return `{ "days": [1,2,3,4,5,6,7], "start": "00:00", "end": "24:00" }` so tablet apps older than 0.13 (which gate on a schedule) track all day. The 0.13 app ignores it.
- `PUT /api/settings/tracking-schedule` → `410`.
- `GET /api/sync/pull` also returns `trackingConsentAt` (the caller's).

## Consent

`POST /api/tracking/consent` (AGENT, MANAGER) sets `users.tracking_consent_at = now` and returns `{ trackingConsentAt }`. It records the **latest** acceptance: the 0.13 app shows its new notice (tracked whenever signed in) once and posts again when the agent accepts it.

## Upload (Android)

`POST /api/tracking/points` (AGENT, MANAGER)
```jsonc
{ "points": [ { "recordedAt": "…", "lat": 9.3105, "lng": 123.307,
                "accuracy": 8.5, "speed": 3.1, "bearing": 270, "battery": 82 } ] }   // at most 500
```
→ `{ "accepted": 120, "duplicates": 3, "rejected": 2, "rejectedReasons": { "accuracy": 2 } }`. `rejectedReasons` counts rejects by reason (`invalid`, `time`, `range`, `accuracy`, `future`, `old`).
- A point is **rejected** (not stored) if it is more than 10 minutes in the future, is older than 30 days, has lat/lng out of range, or has accuracy above 500 m.
- **Duplicates** are points with the same agent and `recordedAt`, and they're ignored.
- The agent is always `req.user`.
- After the insert, stops for the affected agent-days are recomputed. This is debounced to at most once every 60 s per agent-day.
- New points from an AGENT are pushed to open map streams right away (see [Live stream](#live-stream)).

Tablet cadence (app 0.10+): a high-accuracy fix every ~5 s while moving (at least 5 m apart, no OS batching) and one fix a minute while standing still. Each fix is uploaded as soon as it's recorded. Offline, points queue on the tablet and go out when the network returns (retries back off 5 → 60 s).

## Device log

The tablet records **state changes** while the agent is signed in and uploads them like points (queued offline, so data switched off only delays them). The server pairs each "off" event with the next "on" event of the same kind to make **gaps**, and clips them to the Manila day (00:00–24:00; `/device-log` returns those bounds as `workStart`/`workEnd`).

| kind | opens / closes | meaning |
|---|---|---|
| `power` | `power_off` / `power_on` | Tablet off. `power_off` has `detail.estimated: true` when no shutdown broadcast was seen (battery pulled/died, crash): its time is then the last heartbeat (±1 min). `detail.battery` ≤ 5 → battery died. |
| `app` | `app_stopped` / `app_started` | The tracking service died without stopping on the same boot (force-stop, or the phone killed it) for > 3 min |
| `mock` | `mock_on` / `mock_off` | Fixes came from a fake-GPS app (those fixes are not stored) |
| `gps` | `gps_off` / `gps_on` | Location turned off in quick settings |
| `permission` | `permission_revoked` / `permission_granted` | Precise "all the time" location removed |
| `airplane` | `airplane_on` / `airplane_off` | Airplane mode |
| `data` | `data_off` / `data_on` | Mobile data switched off (only on tablets with a SIM) |
| `signal` | `no_signal` / `signal_back` | No internet with data on; gaps < 2 min are ignored |
| `battery` | `battery_restricted` / `battery_ok` | Android battery optimisation is not disabled for the app (it may pause tracking). Warning only: location is still recorded, so it counts as neither No location nor Offline; it ranks last in the live alerts |
| `clock` | `auto_time_off` / `auto_time_on` | Automatic date/time turned off |
| `session` | `signed_out` / `signed_in` | **Server-made** (see "Sessions"). The agent's tablet session ended: a manager's sign-out code, or the server revoked the tokens. Ranks first in the live alerts |

One-off events: `clock_changed` (`detail.shiftMs`, the clock was set by hand), `clock_skew` (server-made, see below) and `session_reset` (server-made, see "Sessions").
"No location" time = union of `session`, `power`, `app`, `mock`, `gps`, `permission`. "Offline" time = union of `data`, `airplane`, `signal` (GPS is still recorded then).

`POST /api/tracking/events` (AGENT, MANAGER; consent required like points)
```jsonc
{ "events": [ { "type": "power_off", "at": "…", "detail": { "battery": 64, "estimated": true } } ],   // at most 500
  "sentAt": "…" }   // device clock at send time
```
→ `{ accepted, duplicates, rejected }`. Rejected: unknown type, a server-made type (`clock_skew`, `signed_out`, `signed_in`, `session_reset`), bad time, > 10 min in the future, > 30 days old. Duplicates: same agent + type + `at`. `detail` keeps only `battery`, `estimated`, `shiftMs`. When `sentAt` differs from the server clock by ≥ 5 min the server stores a `clock_skew` event (`detail.shiftMs`, device ahead > 0), at most once an hour.

`GET /api/tracking/device-log?agentId=4&date=YYYY-MM-DD` (MANAGER)
```jsonc
{ "agentId": 4, "date": "2026-10-27", "workStart": "…" | null, "workEnd": "…" | null,   // null on a day off
  "gaps": [ { "kind": "power", "startedAt": "…", "endedAt": "…", "open": false, "durationS": 8580,
              "detail": { "battery": 64, "estimated": true } } ],   // open = still going (endedAt = now)
  "instants": [ { "type": "clock_changed", "at": "…", "detail": { "shiftMs": -3600000 } } ],
  "summary": { "noLocationS": 8580, "offlineS": 2400, "byKind": { "power": 8580, "data": 2400 } } }
```
For a `session` gap the server adds `detail.issuedBy` (`{ id, firstName, lastName }` of the manager who made the code, or null). A sign-out from before the 7-day look-back still counts until the next sign-in.
Device events are purged with the points after 365 days. Logic: `server/src/lib/deviceEvents.js` (pure, tested).

## Sessions

Only the server writes these (`server/src/lib/session.js`, pure parts tested). The tablet app (0.12+) identifies itself with `installId` (a random id kept until the app's data is cleared or it is uninstalled) and `deviceId` (SHA-256 of Android's `ANDROID_ID`, which survives a reinstall and changes on a factory reset).

`POST /api/auth/tablet-session` (signed in) `{ installId, deviceId }` → `{ ok: true, reset: null | "data_cleared" | "other_tablet" }`. The app calls it once it has **accepted** a sign-in (so a sign-in the app refuses, e.g. another account's unsynced orders, is never logged), and once after updating to 0.12 while signed in; until it succeeds it retries at the next app start and sync. For an AGENT it writes `signed_in` (nothing when this install's session is already the open one); other roles get `{ ok: true }` and nothing is written. `400` without a valid `installId`.

`POST /api/auth/login` from a tablet app older than 0.12 (OkHttp user agent, no `installId`) is refused for AGENT accounts with `426` "This version of the Marbingo Field app is too old. Update the app to sign in.", because those versions sign out without a code. 0.12+ sends `installId` with the login. Browsers are not affected; web logins are never logged.

Wrong passwords are limited for every client (`server/src/lib/loginLimit.js`): 5 for one account from one network, 30 from one network, 50 per hour for one account from anywhere. Then `429` with `Retry-After` and "Too many wrong passwords. Try again in 15 minutes."

| event | written when | `detail` |
|---|---|---|
| `signed_in` | An AGENT's tablet reports its session (`POST /api/auth/tablet-session`) | `{ installId, deviceId }` |
| `session_reset` | Same moment, when the agent's last session event is a `signed_in` from **another** install, i.e. the agent got back to the sign-in screen without a sign-out code | `{ reason: "data_cleared" }` (same device: app data cleared or reinstalled) or `{ reason: "other_tablet" }` (another or factory-reset tablet). The same install signing in again (tokens unused for 7+ days, a sign-in that didn't finish) is not a reset. |
| `signed_out` | A valid sign-out code was used | `{ reason: "code", codeId, issuedById, installId?, discarded? }` (`discarded`: `{ orders?, visits?, points?, other? }` unsent items the agent chose to delete) |
| `signed_out` | The server revoked an agent's tokens while a tablet session (0.12+) was open | `{ reason: "password_changed" }` (the agent changed it on the web), `"password_reset"` (a manager set a new one) or `"deactivated"` |

## Sign-out codes

An AGENT can only sign out of the tablet app with a one-time code from a manager (MANAGER accounts sign out freely). Logic: `server/src/lib/signOutCode.js` (pure, tested).
- 6 random digits, valid 30 minutes, single use, bound to the agent. Only an HMAC of it is stored (`sign_out_codes.code_hash`, keyed from `JWT_SECRET`).
- One active code per agent: making a new one revokes the old one. At most 10 per agent per hour (`429`).
- 5 wrong tries lock the code (the manager makes a new one). A code stops working if the manager who made it is no longer an active MANAGER.
- Checked online only: the server owns the clock, expiry and the tries, so the tablet's clock doesn't matter.

`POST /api/tracking/agents/:id/sign-out-code` (MANAGER) → `201 { id, code: "482913", expiresAt, agent }`. The code is shown once; `404` if the user isn't an active AGENT.
`GET /api/tracking/sign-out-codes?agentId=4&limit=10` (MANAGER) → `[ { id, agentId, issuedBy, createdAt, expiresAt, usedAt, revokedAt, attempts, status } ]`, newest first, `status` = `active | used | locked | revoked | expired`. Never returns the code.
`DELETE /api/tracking/sign-out-codes/:id` (MANAGER) revokes an unused code → the row.

`POST /api/auth/sign-out` (any signed-in user) `{ code: "482 913", installId, deviceId, discarded? }`
- AGENT: `200 { ok: true, signedOutAt }` writes `signed_out` and pushes `device` on the live stream. Errors: `400` (not 6 digits), `403 { error, reason: "wrong", remaining }`, `403 { reason: "locked" }`, `403 { reason: "no_code" }` (none active, expired, revoked or used). The same code sent again within 2 min of its use returns `200` (the tablet missed the answer) without a second event, but only while that sign-out is still the agent's last session event: after signing in again the used code is refused (`no_code`).
- Other roles: `200` and nothing is written.
- The tablet keeps its tokens and data until it gets the `200`; tokens are not revoked server-side.

## Live

`GET /api/tracking/live` (MANAGER) returns every active AGENT:
```jsonc
[ { "agent": { "id": 4, "firstName": "Ramon", "lastName": "Dela Cruz" },
    "status": "tracking",          // tracking (last point < 5 min) | signal_lost (stale or none) | signed_out
    "session": { "signedOutAt", "reason", "issuedById", "issuedBy": { "id", "firstName", "lastName" } | null, "discarded" } | null,
    "last": { "recordedAt", "lat", "lng", "accuracy", "speed", "battery" } | null,
    "todayStops": 4, "todayDistanceM": 18250,
    "alert": { "kind": "data", "since": "…", "detail": null } | null,   // most serious open device-log gap (not signal), at any hour
    "todayNoLocationS": 0, "todayOfflineS": 600,
    "app": { "versionCode": 16, "versionName": "0.16-staging", "device": "Samsung SM-T225, Android 13", "seenAt": "…" } | null } ]
```
`app` is the tablet build the agent last used (see field-api.md → App version and updates); null until a 0.16+ app calls in.
`session` is set while the agent's last session event is a `signed_out` (any age). The status is then `signed_out`, even with points from the last 5 minutes (the final upload), unless a point was recorded more than 2 min after the sign-out (another session is still tracking).
The web map reloads it on every stream `ready`, and also polls it every 60 s while the stream is connected (30 s otherwise).

## Live stream

`GET /api/tracking/stream` (MANAGER) is a Server-Sent Events stream that pushes changes as they happen, so the web map moves within seconds. Send the access token as `Authorization: Bearer …`. The web map reads it with `fetch()`, not `EventSource`, so the token never appears in a URL or an access log.
```text
retry: 3000

event: ready
data: {"serverTime":"…"}

event: points
data: {"agentId":4,"points":[{"t":"…","lat":9.3105,"lng":123.307,"accuracy":8.5,"speed":1.2,"battery":82}],"more":false,"serverTime":"…"}

: ping
```
| event | data | sent when |
|---|---|---|
| `ready` | `{ serverTime }` | Right after connecting. Clients reload `/live` (and the selected track) on every `ready`, which covers anything missed while disconnected. |
| `points` | `{ agentId, points: [{ t, lat, lng, accuracy, speed, battery }], more, serverTime }` | An AGENT's upload stored new points. Sorted by `t`, at most the newest 50; `more: true` means the upload stored more (refetch the track). The map shows an agent as tracking only when the newest `t` is under 5 min older than `serverTime` (not the viewer's clock). Clients dedupe by `t` and never move a marker back in time. |
| `device` | `{ agentId }` | Device-log events were stored, including the server-made session events (sign-in, sign-out, revoked tokens). Refetch `/live` for alerts and status. |
| `stops` | `{ agentId, day, count }` | Stops for that agent-day were recomputed after new uploads (at most once a minute per agent-day). |
| `auth` | `{ reason: "expired" \| "revoked" }` | The access token expired, or the user was deactivated, signed out everywhere or is no longer a MANAGER (checked every 60 s). The server then closes the stream: refresh the token and reconnect. |
| `bye` | `{ reason: "replaced" \| "slow" }` | The same user opened a 6th stream (the oldest one is closed), or the client fell 256 KB behind. |

- A `: ping` comment every 20 s keeps nginx (`proxy_read_timeout` 60 s) from closing an idle stream. The response sets `X-Accel-Buffering: no`, so nginx passes events through unbuffered without any config change.
- Limits: 5 streams per user and 50 in total (`503` beyond that).
- The hub is in-process (`server/src/lib/liveHub.js`), so the API must run as **one** process (PM2 `instances: 1`). More processes would need a shared bus such as Postgres `LISTEN/NOTIFY`.

## Track

`GET /api/tracking/track?agentId=4&date=YYYY-MM-DD&from=HH:MM&to=HH:MM` (MANAGER). `date` defaults to today. `from` and `to` are optional Manila times that clip the day.
```jsonc
{ "agentId": 4, "date": "2026-10-26",
  "snapped": true,                                   // false = raw simplified GPS (OSRM unavailable)
  "route": [[lat, lng], …],                          // the line to draw
  "points": [ { "t": "…", "lat", "lng", "accuracy" } ],   // raw (thinned to ≤ 2000), for playback
  "summary": { "distanceM": 18250, "movingS": 9300, "stoppedS": 7200, "trafficS": 600,
               "stops": 6, "trafficStops": 2, "storesVisited": 4, "firstAt": "…", "lastAt": "…" } }
```
`stops`, `storesVisited` and `stoppedS` leave out stops classified as traffic; their time counts in `movingS` and `trafficS`.

## Stops

`GET /api/tracking/stops?agentId=&from=YYYY-MM-DD&to=YYYY-MM-DD&timeFrom=HH:MM&timeTo=HH:MM&customerId=&near=lat,lng&radius=300&minMinutes=3` (MANAGER). Every parameter is optional. The date range defaults to today. `near` and `radius` filter stops by distance from a point, with radius in metres (default 300).
```jsonc
[ { "id": 51, "agent": { "id", "firstName", "lastName" }, "day": "2026-10-26",
    "startedAt": "…", "endedAt": "…", "durationS": 840, "lat", "lng",
    "customer": { "id": 3, "name": "Aling Nena Store" } | null, "pointCount": 52,
    "kind": "visit" | "stop" | "traffic", "trafficScore": 8, "confidence": "low" | "medium" | "high",
    "reasons": [ { "code": "same_heading", "text": "Kept going the same way after the stop" } ],
    "label": "traffic" | "stop" | null, "placeId": 17 } ]
```
Results are sorted by `startedAt` ascending and include traffic stops (the map shows them as a grey car and leaves them out of counts). `GET /live` `todayStops` and `/visits` leave them out.

### Traffic or real stop
Every stop is scored when stops are rebuilt (`server/src/lib/stopKind.js`): `trafficScore` (0–100) is how likely the agent was stuck in traffic, from the vehicle's own path (no road map): arriving and leaving at driving speed in the same direction, inching forward in one direction, staying on the line of travel, versus standing still for long or walking around. `kind` is `traffic` at 65 or more. A stop at a store, or with a visit, visit photo, order or truck sale during the stop (±90 s), is never traffic. Points without speed (app before 0.10) give `confidence: "low"` and are never traffic. `reasons` explain the score; raw measurements are kept in `agent_stops.features` for re-tuning.

**Places (pattern table).** Each stop belongs to a `stop_places` row (stops within ~40 m, across days and agents) with counts of stops, days, agents and manager labels. A place marked as traffic before raises the score there, one marked as a real stop lowers it (at most ±1.5 logits, full strength after 4 labels); a place with stops on 3+ days and no labels is nudged towards a real stop.

`POST /api/tracking/stops/:id/label` (MANAGER) `{ "kind": "traffic" | "stop" | null }` saves (or with `null` clears) a manager's correction in `stop_labels`, rebuilds that agent-day and returns the rebuilt stop (stop ids change on every rebuild; labels are matched back by time overlap). It also sends the live `stops` event. 400 for a bad `kind`, 404 when the stop no longer exists (reload).

## Visits to a store

`GET /api/tracking/visits?customerId=3&from=&to=` (MANAGER) returns the same shape as stops, filtered to that store (newest first, at most 200), plus `summary: { visits, totalS, lastVisitAt }`.

## Store locations

The customer JSON (see field-api.md) gains `lat`, `lng`, `locationSource` (`gps|manual|null`), `locationAccuracy`, `locatedAt`.
- `POST /api/customers` and `POST /api/orders/batch` customers accept `lat`, `lng`, `locationAccuracy` (source `gps` when coming from AGENT).
- `PUT /api/customers/:id` accepts the same.
- `PUT /api/customers/:id/location` (MANAGER, INVENTORY) `{ lat, lng }` sets source `manual` (a web pin drag) and returns `{ customer }`.
- `GET /api/customers?located=0|1` filters to stores without or with a location.

## Roles

The map endpoints (`live`, `stream`, `track`, `stops`, `visits`, `device-log`) and the sign-out code endpoints are MANAGER only. Upload (points, events) and consent are for AGENT (and MANAGER, for testing). Every other role gets 403.

## Retention

Once a day (at startup and then every 24 h), the server deletes `location_points` with `recordedAt` older than 365 days, along with the matching `track_cache` rows. `agent_stops` are kept.
