// Lay the taps still sitting on the phone back over a stop list, so a list from
// the server (or from the cached page) can't show finished work as open again.
export function applyQueued(stops, rows) {
  if (!rows?.length) return stops;
  return stops.map((stop) => rows.filter((r) => r.jobId === stop.id).reduce((s, r) => {
    if (r.kind === 'complete') return { ...s, status: 'done' };
    const b = r.body || {};
    if (b.action === 'undo_start') return { ...s, status: 'scheduled' };
    if (b.action === 'status') {
      return b.status === 'arrived' ? { ...s, status: b.status, timeIn: s.timeIn || b.at } : { ...s, status: b.status };
    }
    if (b.action === 'load') {
      return { ...s, items: (s.items || []).map((i) => (i.id === b.itemId ? { ...i, loadedAt: b.loaded ? b.at : null } : i)) };
    }
    return s;
  }, stop));
}
