'use client';
import { useEffect, useMemo, useState } from 'react';
import RouteMap from './RouteMap';

// The driver's run on a map, above the stop list, with their own position. Pins carry the same
// numbers as the cards. The map needs signal; the list below does not.
const mapsDirections = (stops) => {
  const list = stops.slice(0, 10).map((s) => [s.address, s.city, s.postal].filter(Boolean).join(', '));
  const destination = list.pop();
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(destination)}`
    + (list.length ? `&waypoints=${encodeURIComponent(list.join('|'))}` : '');
};

export default function DriverRouteMap({ date, stops, online = true }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const open = stops.filter((s) => !['done', 'failed'].includes(s.status));
  // What, when it changes, means the route on the map is out of date.
  const version = stops.map((s) => `${s.id}.${s.seq ?? ''}.${s.status}.${s.address}`).join('|');
  const labels = useMemo(() => Object.fromEntries(open.map((s, i) => [s.id, i + 1])), [version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!online || !stops.length) return undefined;
    let on = true;
    fetch(`/api/driver/route?date=${encodeURIComponent(date || '')}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => { if (!on) return; if (d.error) setError(d.error); else { setData(d); setError(''); } })
      .catch(() => { if (on) setError('No signal for the map. The stop list still works.'); });
    return () => { on = false; };
  }, [date, version, online]); // eslint-disable-line react-hooks/exhaustive-deps

  const runs = useMemo(() => {
    const all = data && (!date || data.date === date) ? data.runs : [];
    // A card tapped Done shows grey straight away, before the office has heard.
    const status = new Map(stops.map((s) => [s.id, s.status]));
    return all.map((r) => ({ ...r, stops: r.stops.map((s) => ({ ...s, status: status.get(s.id) || s.status })) }));
  }, [data, date, version]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!stops.length) return null;
  return (
    <section className="route-panel drv-route" aria-label="Today's route">
      {!online && <p className="hint">Offline: the map will update when you have signal.</p>}
      {error && <p className="hint">{error}</p>}
      <RouteMap runs={runs} labels={labels} showMe height={320} />
      {open.length > 1 && (
        <a className="drv-btn drv-route-open" href={mapsDirections(open)} target="_blank" rel="noopener noreferrer">
          🗺️ Open the {open.length > 10 ? 'next 10' : `${open.length}`} stops in Google Maps
        </a>
      )}
    </section>
  );
}
