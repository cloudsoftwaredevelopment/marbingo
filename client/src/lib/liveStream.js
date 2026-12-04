// Live map stream over fetch (EventSource cannot send an Authorization header).
// No imports on purpose: this module is unit-tested under plain node.

// Splits buffer+chunk into complete SSE frames; `rest` is the unfinished tail.
export function parseSSE(buffer, chunk) {
  let text = buffer + chunk;
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  // A trailing CR may be half of a CRLF split across chunks: hold it back.
  let held = '';
  if (text.endsWith('\r')) { held = '\r'; text = text.slice(0, -1); }
  text = text.replace(/\r\n|\r/g, '\n');
  const parts = text.split('\n\n');
  const rest = parts.pop() + held;
  const frames = [];
  for (const part of parts) {
    if (!part) continue;
    let event = 'message';
    let id;
    const data = [];
    let sawField = false;
    for (const line of part.split('\n')) {
      if (!line || line[0] === ':') continue;
      const i = line.indexOf(':');
      const name = i < 0 ? line : line.slice(0, i);
      let val = i < 0 ? '' : line.slice(i + 1);
      if (val[0] === ' ') val = val.slice(1);
      sawField = true;
      if (name === 'event') event = val;
      else if (name === 'data') data.push(val);
      else if (name === 'id') id = val;
    }
    if (!sawField) { frames.push({ event: 'message', data: '', comment: true }); continue; }
    if (!data.length) continue; // retry:/id: only; nothing to dispatch
    const f = { event, data: data.join('\n') };
    if (id !== undefined) f.id = id;
    frames.push(f);
  }
  return { frames, rest };
}

const BASE = [1000, 2000, 5000, 10000, 30000];
export function nextDelay(attempt, rand = Math.random) {
  return BASE[Math.min(attempt, BASE.length - 1)] * (0.7 + 0.6 * rand());
}

const sleep = (ms, signal) => new Promise((resolve) => {
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done);
});

export function openLiveStream({ url, getToken, refresh, onEvent, onStatus, fetchImpl = globalThis.fetch, watchdogMs = 45000, delay = sleep }) {
  let closed = false;
  const life = new AbortController(); // aborted by close()
  let conn = null; // controller of the current fetch
  const status = (s) => { if (!closed) onStatus?.(s); };
  const emit = (e) => { if (!closed) onEvent?.(e); };

  async function run() {
    let attempt = 0;
    let needRefresh = false;
    let first = true;
    let was401 = false; // a 401 right after a refresh means back off, not spin
    while (!closed) {
      status(first ? 'connecting' : 'reconnecting');
      first = false;
      if (needRefresh) {
        needRefresh = false;
        try { await refresh(); } catch (e) {
          if (closed) return;
          if (e?.fatal) { status('stopped'); return; }
          await delay(nextDelay(attempt++), life.signal);
          continue;
        }
      }
      conn = new AbortController();
      let timer = null;
      const kick = () => { clearTimeout(timer); timer = setTimeout(() => conn.abort(), watchdogMs); };
      const onLife = () => conn.abort();
      life.signal.addEventListener('abort', onLife);
      let stop = false;
      try {
        kick();
        const res = await fetchImpl(url, {
          headers: { Authorization: 'Bearer ' + getToken(), Accept: 'text/event-stream' },
          cache: 'no-store',
          signal: conn.signal
        });
        if (closed) return;
        if (res.status === 401) {
          clearTimeout(timer);
          try { await res.body?.cancel(); } catch { /* ignore */ }
          try { await refresh(); } catch (e) {
            if (closed) return;
            if (e?.fatal) { status('stopped'); return; }
            await delay(nextDelay(attempt++), life.signal);
            continue;
          }
          if (was401) await delay(nextDelay(attempt++), life.signal);
          was401 = true;
          continue; // reconnect immediately after a successful refresh
        }
        if (res.status === 403) { clearTimeout(timer); status('stopped'); return; }
        if (!res.ok || !res.body) {
          clearTimeout(timer);
          try { await res.body?.cancel(); } catch { /* ignore */ }
          status('reconnecting');
          await delay(nextDelay(attempt++), life.signal);
          continue;
        }
        status('live');
        was401 = false;
        const reader = res.body.getReader();
        // Make a pending read() end on abort even if the body does not error by itself.
        conn.signal.addEventListener('abort', () => { reader.cancel().catch(() => {}); });
        const dec = new TextDecoder('utf-8', { fatal: false });
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          kick();
          attempt = 0;
          const out = parseSSE(buf, dec.decode(value, { stream: true }));
          buf = out.rest;
          for (const f of out.frames) {
            if (f.comment) continue;
            let data = f.data;
            try { data = JSON.parse(f.data); } catch { /* keep raw string */ }
            emit({ event: f.event, data });
            if (f.event === 'auth') needRefresh = true;
            if (f.event === 'bye' && data?.reason === 'replaced') { stop = true; break; }
          }
          if (stop) { try { await reader.cancel(); } catch { /* ignore */ } break; }
        }
      } catch {
        // network error, watchdog abort or close(): handled below
      } finally {
        clearTimeout(timer);
        life.signal.removeEventListener('abort', onLife);
        conn.abort();
      }
      if (closed) return;
      if (stop) { status('stopped'); return; }
      status('reconnecting');
      if (needRefresh) { attempt = 0; continue; }
      await delay(nextDelay(attempt++), life.signal);
    }
  }
  run().catch(() => {});

  return {
    close() {
      if (closed) return;
      closed = true;
      life.abort();
    }
  };
}
