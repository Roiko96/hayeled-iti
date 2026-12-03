import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'react';
import { useApp } from './Home';
import { ago, KIND } from './text';

const TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const ISRAEL: L.LatLngTuple = [31.9, 34.9];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function pin(html: string, color: string, cls = '') {
  return L.divIcon({ className: '', iconSize: [38, 38], iconAnchor: [19, 19], html: `<span class="map-pin ${cls}" style="--c:${color}">${html}</span>` });
}

export function MapView() {
  const { snap, st, now } = useApp();
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView(ISRAEL, 8);
    L.tileLayer(TILES, { attribution: ATTR, maxZoom: 19 }).addTo(m);
    L.control.zoom({ position: 'bottomleft' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => { m.remove(); map.current = null; };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const pts: L.LatLngTuple[] = [];
    for (const p of snap.places) {
      L.circle([p.lat, p.lng], { radius: p.radius, color: '#12805C', weight: 1.5, fillOpacity: 0.1 }).addTo(g);
      L.marker([p.lat, p.lng], { icon: pin(KIND[p.kind].emoji, '#ffffff', 'place') }).bindPopup(esc(p.name)).addTo(g);
      pts.push([p.lat, p.lng]);
    }
    for (const w of snap.watches) {
      if (w.phase !== 'ask' || !w.anchor || (w.kind !== 'drive' && w.kind !== 'sos')) continue;
      L.marker([w.anchor.lat, w.anchor.lng], { icon: pin(w.kind === 'drive' ? '🚗' : '🆘', '#D7263D', 'hot'), zIndexOffset: 500 })
        .bindPopup(w.kind === 'drive' ? 'כאן הרכב עצר' : 'מיקום קריאת החירום').addTo(g);
      pts.push([w.anchor.lat, w.anchor.lng]);
    }
    for (const mem of snap.members) {
      if (!mem.pos) continue;
      L.circle([mem.pos.lat, mem.pos.lng], { radius: mem.pos.acc, color: mem.color, weight: 0, fillOpacity: 0.12 }).addTo(g);
      L.marker([mem.pos.lat, mem.pos.lng], { icon: pin(esc(mem.name.slice(0, 1)), mem.color, 'person') })
        .bindPopup(`${esc(mem.name)}<br>${ago(mem.pos.ts, now)}, דיוק ${Math.round(mem.pos.acc)} מ׳`).addTo(g);
      pts.push([mem.pos.lat, mem.pos.lng]);
    }
    for (const c of snap.children) {
      // children without their own device are shown where their responsible adult is
      const holder = c.state.memberId ? st.members[c.state.memberId] : undefined;
      const pos = c.pos ?? (c.state.status === 'place' || c.state.status === 'home' ? (c.state.placeId ? st.places[c.state.placeId] : undefined) : holder?.pos);
      if (!pos) continue;
      const off = c.pos ? 0 : 0.00012;
      L.marker([pos.lat + off, pos.lng + off], { icon: pin(c.emoji, c.color, 'kid'), zIndexOffset: 300 })
        .bindPopup(`${esc(c.name)}${c.pos ? `<br>מכשיר הילד, ${ago(c.pos.ts, now)}` : '<br>לפי האישור האחרון'}`).addTo(g);
      pts.push([pos.lat, pos.lng]);
    }
    if (!fitted.current && pts.length) {
      fitted.current = true;
      m.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 16 });
    }
  }, [snap, st, now > 0 && Math.floor(now / 30_000)]);

  const none = !snap.places.length && !snap.members.some((m) => m.pos) && !snap.children.some((c) => c.pos);
  return (
    <main className="map-page">
      <div ref={el} className="map" />
      {none && <p className="map-empty">כשתאפשרו מיקום ותשמרו מקומות, הם יופיעו כאן.</p>}
    </main>
  );
}

/** Drag the map under the fixed pin to choose a spot. */
export function PlacePicker({ value, radius, onChange, mine }: {
  value: { lat: number; lng: number } | null; radius: number; mine: { lat: number; lng: number } | null;
  onChange(v: { lat: number; lng: number }): void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const circle = useRef<L.Circle | null>(null);
  const cb = useRef(onChange);
  cb.current = onChange;

  useEffect(() => {
    if (!el.current) return;
    const start = value ?? mine;
    const m = L.map(el.current, { zoomControl: false }).setView(start ? [start.lat, start.lng] : ISRAEL, start ? 17 : 8);
    L.tileLayer(TILES, { attribution: ATTR, maxZoom: 19 }).addTo(m);
    circle.current = L.circle(m.getCenter(), { radius, color: '#12805C', weight: 2, fillOpacity: 0.12 }).addTo(m);
    m.on('move', () => circle.current?.setLatLng(m.getCenter()));
    m.on('moveend', () => { const c = m.getCenter(); cb.current({ lat: c.lat, lng: c.lng }); });
    if (start) cb.current({ lat: start.lat, lng: start.lng });
    map.current = m;
    setTimeout(() => m.invalidateSize(), 250);
    return () => { m.remove(); map.current = null; };
  }, []);

  useEffect(() => { circle.current?.setRadius(radius); }, [radius]);

  return (
    <div className="picker">
      <div ref={el} className="picker-map" />
      <span className="picker-pin" aria-hidden="true">📍</span>
      <button type="button" className="btn light picker-me" disabled={!mine} onClick={() => mine && map.current?.setView([mine.lat, mine.lng], 17)}>המיקום שלי</button>
    </div>
  );
}
