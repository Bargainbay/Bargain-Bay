'use client';
import { useEffect, useRef, useState } from 'react';
import { importMaps, mapsKey } from '../lib/maps';
import { decodePolyline } from '../lib/polyline';

// The day's route on a map: numbered stops in driving order, the road line between them, and where
// people are now. Used by the office board and the driver app.

export const RUN_COLOURS = ['#1d4ed8', '#b91c1c', '#15803d', '#7c3aed', '#c2410c', '#0e7490', '#be185d', '#4d7c0f'];
const GREY = '#8a8a8a';
const UNASSIGNED = '#d97706';
const STATUS = { on_the_way: 'On the way', arrived: 'There now', done: 'Done', failed: "Couldn't complete" };

export const colourOf = (run, i) => (run.driverId ? RUN_COLOURS[i % RUN_COLOURS.length] : UNASSIGNED);

// Built with text nodes: names and addresses come from outside.
function infoBox(stop, runName) {
  const box = document.createElement('div');
  box.style.cssText = 'font: 14px/1.45 system-ui, sans-serif; color: #222; max-width: 240px';
  const line = (text, bold) => {
    if (!text) return;
    const el = document.createElement('div');
    el.textContent = text;
    if (bold) el.style.fontWeight = '700';
    box.appendChild(el);
  };
  line(stop.name, true);
  line(stop.address);
  line(stop.windowStart && stop.windowEnd ? `Window ${stop.windowStart}–${stop.windowEnd}` : '');
  line([runName, STATUS[stop.status]].filter(Boolean).join(' · '));
  const go = document.createElement('a');
  go.href = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(stop.address)}`;
  go.target = '_blank';
  go.rel = 'noopener noreferrer';
  go.textContent = 'Navigate →';
  go.style.cssText = 'display: inline-block; margin-top: 6px; font-weight: 700';
  box.appendChild(go);
  return box;
}

// `runs` from /api/.../route; `labels` { jobId: "3" } so pins match the numbers on the cards;
// `live` [{ id, name, lat, lng, fresh }]; `showMe` draws this phone's own position.
export default function RouteMap({ runs = [], labels = {}, live = [], only = null, showMe = false, focus = null, height = 360 }) {
  const box = useRef(null);
  const map = useRef(null);
  const info = useRef(null);
  const drawn = useRef([]);
  const people = useRef([]);
  const me = useRef(null);
  const framed = useRef('');
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false;
    importMaps(['core', 'maps', 'marker']).then((g) => {
      if (dead || !box.current || map.current) return;
      if (!g) { setFailed(true); return; }
      map.current = new g.Map(box.current, {
        center: { lat: 43.8354, lng: -79.0849 }, zoom: 10,
        mapTypeControl: false, streetViewControl: false, fullscreenControl: true, gestureHandling: 'cooperative'
      });
      info.current = new g.InfoWindow();
      // Live road traffic, drawn by Google over the map.
      new g.TrafficLayer({ map: map.current });
      setReady(true);
    }).catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; };
  }, []);

  useEffect(() => {
    if (!ready) return;
    const g = window.google.maps;
    drawn.current.forEach((x) => x.setMap(null));
    drawn.current = [];
    const bounds = new g.LatLngBounds();
    const seen = [];
    runs.forEach((run, i) => {
      if (only !== null && run.driverId !== only) return;
      const colour = colourOf(run, i);
      for (const p of run.paths || []) {
        const path = decodePolyline(p);
        if (path.length) drawn.current.push(new g.Polyline({ map: map.current, path, strokeColor: colour, strokeOpacity: 0.8, strokeWeight: 4 }));
      }
      const pin = (at, text, fill, scale, title, onClick, z) => {
        const m = new g.Marker({
          map: map.current, position: at, title, zIndex: z,
          label: text ? { text, color: '#fff', fontSize: '12px', fontWeight: '700' } : null,
          icon: { path: g.SymbolPath.CIRCLE, scale, fillColor: fill, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 }
        });
        if (onClick) m.addListener('click', () => onClick(m));
        drawn.current.push(m);
        bounds.extend(at);
      };
      if (run.base?.lat != null && run.driverId) pin({ lat: run.base.lat, lng: run.base.lng }, 'B', '#333', 9, `Start: ${run.base.name}`, null, 1);
      for (const s of run.stops) {
        const closed = ['done', 'failed'].includes(s.status);
        const now = ['on_the_way', 'arrived'].includes(s.status);
        const text = !run.driverId ? '?' : closed ? '✓' : String(labels[s.id] ?? '');
        const open = (m) => { info.current.setContent(infoBox(s, run.name)); info.current.open({ map: map.current, anchor: m }); };
        if (s.pickupAt && !closed) pin(s.pickupAt, 'P', colour, 9, `Pickup for ${s.name}: ${s.pickupAddress}`, null, 2);
        if (!s.at) continue;
        seen.push(`${s.id}:${s.at.lat},${s.at.lng}`);
        pin(s.at, text, closed ? GREY : colour, now ? 16 : closed ? 10 : 13, s.name, open, closed ? 3 : now ? 10 : 5);
      }
    });
    // Frame the run when what is on it changes, not on every refresh: a map that jumps back while
    // somebody is looking around is worse than a still one.
    const key = `${only}|${seen.sort().join(';')}`;
    if (seen.length && key !== framed.current) { map.current.fitBounds(bounds, 48); framed.current = key; }
  }, [ready, runs, labels, only]);

  useEffect(() => {
    if (!ready) return;
    const g = window.google.maps;
    people.current.forEach((x) => x.setMap(null));
    people.current = live.filter((p) => p.lat != null && p.lng != null).map((p) => new g.Marker({
      map: map.current, position: { lat: p.lat, lng: p.lng }, zIndex: 20,
      title: `${p.name}${p.fresh ? ' (now)' : ' (last known position)'}`,
      label: { text: String(p.name || '?').slice(0, 2), color: p.fresh ? '#fff' : '#555', fontSize: '10px', fontWeight: '700' },
      icon: { path: 'M -12,-9 L 12,-9 L 12,9 L -12,9 Z', fillColor: p.fresh ? '#0E223B' : '#fff', fillOpacity: 1, strokeColor: p.fresh ? '#fff' : GREY, strokeWeight: 2 }
    }));
    // Nothing else on the map: frame the people instead, once.
    if (!framed.current && !runs.some((r) => r.stops.some((s) => s.at)) && people.current.length) {
      const b = new g.LatLngBounds();
      people.current.forEach((m) => b.extend(m.getPosition()));
      map.current.fitBounds(b, 48);
      if (map.current.getZoom() > 13) map.current.setZoom(13);
      framed.current = 'people';
    }
  }, [ready, live, runs]);

  // "Show me where they are": somebody's name was tapped.
  useEffect(() => {
    if (!ready || !focus) return;
    map.current.panTo({ lat: focus.lat, lng: focus.lng });
    map.current.setZoom(14);
  }, [ready, focus]);

  useEffect(() => {
    if (!ready || !showMe || !navigator.geolocation) return undefined;
    const g = window.google.maps;
    const watch = navigator.geolocation.watchPosition((pos) => {
      const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      if (!me.current) {
        me.current = new g.Marker({ map: map.current, zIndex: 30, title: 'You are here', icon: { path: g.SymbolPath.CIRCLE, scale: 8, fillColor: '#2563eb', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 4 } });
      }
      me.current.setPosition(at);
    }, () => {}, { enableHighAccuracy: true, maximumAge: 15000 });
    return () => navigator.geolocation.clearWatch(watch);
  }, [ready, showMe]);

  if (!mapsKey() || failed) {
    return <div className="route-map route-map-off" style={{ height: 80 }}><p className="hint">The map could not be loaded. Check your signal and reload.</p></div>;
  }
  return <div className="route-map" ref={box} style={{ height }} />;
}
