'use client';
import { useEffect, useMemo, useState } from 'react';
import RouteMap, { colourOf } from './RouteMap';

// The office's map of the day, always on the board: every driver's run and the stops nobody has yet.
// `version` changes whenever a stop is added, moved, reordered or finished, which is when the route
// is asked for again. `labels` are the numbers printed on the cards.
export default function DayRouteMap({ date, version, labels, isToday }) {
  const [data, setData] = useState(null);
  const [live, setLive] = useState([]);
  const [only, setOnly] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let on = true;
    fetch(`/api/admin/dispatch?view=route_map&date=${date}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => { if (!on) return; if (d.error) setError(d.error); else { setData(d); setError(''); } })
      .catch(() => { if (on) setError('Could not load the route map.'); });
    return () => { on = false; };
  }, [date, version]);

  useEffect(() => {
    if (!isToday) { setLive([]); return undefined; }
    let on = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      fetch('/api/admin/dispatch?view=live', { cache: 'no-store' }).then((r) => r.json()).then((d) => {
        // Only positions from today's working hours: a dot from last week is not where anybody is.
        if (on && !d.error) setLive((d.drivers || []).filter((p) => p.lat != null && p.ageSeconds != null && p.ageSeconds < 12 * 3600));
      }).catch(() => {});
    };
    load();
    const t = setInterval(load, 60000);
    return () => { on = false; clearInterval(t); };
  }, [isToday]);

  const runs = useMemo(() => (data?.date === date ? data.runs : []), [data, date]);
  const picked = runs.some((r) => r.driverId === only) ? only : null;
  // The board hands over a new object on every render; redraw only when a number actually changes.
  const numbers = JSON.stringify(labels);
  const pins = useMemo(() => JSON.parse(numbers), [numbers]);
  const missing = runs.flatMap((r) => r.stops.filter((s) => !s.at).map((s) => s.name));

  return (
    <section className="route-panel" aria-label="Route map">
      <div className="route-legend">
        <b>Route map</b>
        {runs.length > 1 && (
          <button type="button" className={'route-chip' + (picked === null ? ' active' : '')} onClick={() => setOnly(null)}>Everyone</button>
        )}
        {runs.map((r, i) => (
          <button key={r.driverId || 0} type="button" className={'route-chip' + (picked === r.driverId && picked !== null ? ' active' : '')}
            onClick={() => r.driverId && setOnly(picked === r.driverId ? null : r.driverId)}>
            <span className="route-dot" style={{ background: colourOf(r, i) }} />
            {r.name} · {r.stops.filter((s) => !['done', 'failed'].includes(s.status)).length} to go
          </button>
        ))}
        {runs.length === 0 && <span className="hint" style={{ margin: 0 }}>No stops on this day.</span>}
      </div>
      {error && <div className="error-box">{error}</div>}
      <RouteMap runs={runs} labels={pins} live={live} only={picked} height={440} />
      {missing.length > 0 && <p className="hint">Not on the map (check the address): {missing.join(', ')}</p>}
    </section>
  );
}
