// In-process hub for the Ecosystem Map live stream (Server-Sent Events).
// Requires PM2 instances: 1 (single process). To scale out, replace the bus with pg_notify/LISTEN.
const { EventEmitter } = require('events');

function createHub() {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  return {
    // Synchronous fan-out; one broken subscriber must not starve the others.
    publish(type, data) {
      for (const fn of bus.listeners('msg')) {
        try { fn(type, data); } catch (e) { console.error('live hub subscriber failed', e); }
      }
    },
    subscribe(fn) {
      bus.on('msg', fn);
      return () => bus.off('msg', fn);
    },
    listenerCount() { return bus.listenerCount('msg'); },
  };
}

const hub = createHub();

// Builds one SSE frame. Every frame ends with a blank line.
function formatSse({ event, data, comment, retry } = {}) {
  if (comment !== undefined) return `: ${comment}\n\n`;
  if (retry !== undefined) return `retry: ${retry}\n\n`;
  let out = '';
  if (event) out += `event: ${event}\n`;
  if (data !== undefined) {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    for (const line of text.split('\n')) out += `data: ${line}\n`;
  }
  return `${out}\n`;
}

// Newest `cap` valid points of one upload, oldest first, shaped for the map (no bearing, no names).
function buildPointsPayload(agentId, validPoints, cap = 50) {
  const sorted = [...validPoints].sort((a, b) => a.recordedAt - b.recordedAt);
  const points = sorted.slice(-cap).map((p) => ({
    t: p.recordedAt.toISOString(),
    lat: p.lat,
    lng: p.lng,
    accuracy: p.accuracy ?? null,
    speed: p.speed ?? null,
    battery: p.battery ?? null,
  }));
  // serverTime: the map judges "live" against this, not the viewer's own (possibly wrong) clock.
  return { agentId, points, more: validPoints.length > cap, serverTime: new Date().toISOString() };
}

function createStreamHandler({
  hub: bus, prisma, heartbeatMs = 20000, revalidateMs = 60000, maxTotal = 50, maxPerUser = 5,
  maxBufferedBytes = 262144, now = () => Date.now(),
}) {
  const users = new Map(); // userId -> open connections, oldest first
  let total = 0;

  function handler(req, res) {
    // The client can leave while authenticate() reads the DB: its 'close' has then already fired and
    // would never reach the listener below, leaving a slot, a subscriber and timers behind.
    if (res.destroyed || res.writableEnded || (req.socket && req.socket.destroyed)) return undefined;
    if (total >= maxTotal) {
      return res.status(503).json({ error: 'Too many live map viewers. Try again in a minute.' });
    }
    const userId = req.user.id;
    // Evict the oldest first (close() removes it from the registry).
    for (let open = users.get(userId); open && open.length >= maxPerUser; open = users.get(userId)) {
      open[0].close('bye', { reason: 'replaced' });
    }
    if (!users.has(userId)) users.set(userId, []);
    const list = users.get(userId);

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    if (req.socket) {
      req.socket.setTimeout(0);
      req.socket.setNoDelay(true);
      req.socket.setKeepAlive(true);
    }

    let closed = false;
    let unsubscribe = null;
    const timers = [];
    const conn = { close };
    list.push(conn);
    total += 1;

    function close(event, data) {
      if (closed) return;
      closed = true;
      for (const t of timers) { clearInterval(t); clearTimeout(t); }
      if (unsubscribe) unsubscribe();
      const cur = users.get(userId);
      if (cur) {
        const i = cur.indexOf(conn);
        if (i >= 0) cur.splice(i, 1);
        if (!cur.length) users.delete(userId);
      }
      total -= 1;
      if (event && !res.writableEnded) {
        try { res.write(formatSse({ event, data })); } catch { /* socket already gone */ }
      }
      try { res.end(); } catch { /* socket already gone */ }
    }

    // res 'close', not req 'close': on Node >= 16 req 'close' fires once the GET body is consumed.
    res.on('close', () => close());
    res.on('error', () => close());

    const safe = (fn) => (...args) => {
      try { return fn(...args); } catch (e) { console.error('live stream timer failed', e); }
    };
    const track = (t) => { if (t.unref) t.unref(); timers.push(t); };

    res.write(formatSse({ retry: 3000 }));
    res.write(formatSse({ event: 'ready', data: { serverTime: new Date(now()).toISOString() } }));

    unsubscribe = bus.subscribe((type, payload) => {
      if (closed) return;
      if (res.writableLength > maxBufferedBytes) return close('bye', { reason: 'slow' });
      res.write(formatSse({ event: type, data: payload }));
    });

    track(setInterval(safe(() => {
      if (closed) return;
      if (res.writableLength > maxBufferedBytes) return close('bye', { reason: 'slow' });
      res.write(formatSse({ comment: 'ping' }));
    }), heartbeatMs));

    if (req.tokenExp) {
      track(setTimeout(safe(() => close('auth', { reason: 'expired' })), Math.max(0, req.tokenExp - now())));
    }

    track(setInterval(safe(async () => {
      try {
        const u = await prisma.user.findUnique({
          where: { id: req.user.id }, select: { active: true, tokenVersion: true, role: true },
        });
        if (closed) return;
        if (!u || !u.active || u.tokenVersion !== (req.tokenTv || 0) || u.role !== 'MANAGER') {
          close('auth', { reason: 'revoked' });
        }
      } catch { /* DB hiccup: keep the stream open, try again next round */ }
    }), revalidateMs));
  }

  handler.stats = () => ({ total, users: users.size });
  return handler;
}

module.exports = { hub, createHub, formatSse, buildPointsPayload, createStreamHandler };
