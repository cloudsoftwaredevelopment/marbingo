import { useEffect, useRef, useState } from 'react';
import { getAccessToken, refreshAccessToken } from '../../lib/api';
import { openLiveStream } from '../../lib/liveStream';

// Live agent stream for the map. Closed while the tab is hidden to save the server a connection.
export function useLiveStream({ enabled = true, onEvent } = {}) {
  const [status, setStatus] = useState(document.hidden ? 'paused' : 'connecting');
  const cb = useRef(onEvent);
  cb.current = onEvent;

  useEffect(() => {
    if (!enabled) { setStatus('paused'); return undefined; }
    let handle = null;
    const open = () => {
      if (handle) return;
      handle = openLiveStream({
        url: '/api/tracking/stream',
        getToken: getAccessToken,
        refresh: refreshAccessToken,
        onEvent: (e) => cb.current?.(e),
        onStatus: setStatus
      });
    };
    const close = () => { if (handle) { handle.close(); handle = null; } };
    const onVis = () => {
      if (document.hidden) { close(); setStatus('paused'); } else { close(); open(); }
    };
    if (document.hidden) setStatus('paused'); else open();
    document.addEventListener('visibilitychange', onVis);
    return () => { document.removeEventListener('visibilitychange', onVis); close(); };
  }, [enabled]);

  return status;
}
