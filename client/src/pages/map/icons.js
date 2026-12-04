import L from 'leaflet';

const esc = (s) => String(s).replace(/[&<>"]/g, '');

export const storeIcon = (initials, moving) => L.divIcon({
  className: 'mk-wrap', iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -18], tooltipAnchor: [18, 0],
  html: `<span class="mk-store${moving ? ' moving' : ''}">${esc(initials)}</span>`
});

export const agentIcon = (initials, status) => L.divIcon({
  className: 'mk-wrap', iconSize: [40, 40], iconAnchor: [20, 20], popupAnchor: [0, -20], tooltipAnchor: [20, 0],
  html: `<span class="mk-agent ${status}">${status === 'tracking' ? '<i class="pulse"></i>' : ''}<b>${esc(initials)}</b></span>`
});

export const stopIcon = (n, size, color, amber) => L.divIcon({
  className: 'mk-wrap', iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2],
  html: `<span class="mk-stop${amber ? ' amber' : ''}" style="width:${size}px;height:${size}px;border-color:${color || 'transparent'}">${esc(n)}</span>`
});

// Likely traffic: a small grey car, no number (it isn't counted as a stop).
const CAR = '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11a2 2 0 0 1 2 2v4a1 1 0 0 1-1 1h-1a2 2 0 0 1-4 0H9a2 2 0 0 1-4 0H4a1 1 0 0 1-1-1v-4a2 2 0 0 1 2-2zm2.1 0h9.8l-1.2-3.6a.5.5 0 0 0-.5-.4H8.8a.5.5 0 0 0-.5.4L7.1 11z"/></svg>';
export const trafficIcon = (color) => L.divIcon({
  className: 'mk-wrap', iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -11],
  html: `<span class="mk-traffic" style="border-color:${color || 'transparent'}">${CAR}</span>`
});

export const letterIcon = (letter, cls) => L.divIcon({
  className: 'mk-wrap', iconSize: [26, 26], iconAnchor: [13, 13],
  html: `<span class="mk-pin ${cls}">${esc(letter)}</span>`
});

export const dotIcon = () => L.divIcon({
  className: 'mk-wrap', iconSize: [20, 20], iconAnchor: [10, 10],
  html: '<span class="mk-play"></span>'
});
