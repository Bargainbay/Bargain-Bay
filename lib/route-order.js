// The order a van should take its stops in. PURE — no imports.
//
// Shortest driving, but a promised window is respected: arriving early means waiting for the window
// to open, and arriving after it closes costs far more than any detour, so the order only misses a
// window when no order could keep it (and then it says which).
//
// `minutes[i][j]` is the drive from node i to node j. Node 0 is where the van starts; stop k of
// `stops` is node k+1. `end` (optional) is a node the run finishes at.

export const SERVICE_MINUTES = 25;   // time on site, per stop
const LATE_WEIGHT = 20;              // a minute past a promise costs this many minutes of driving
const MISSED_WEIGHT = 0.25;          // the same, for a promise already broken before the van sets off
const WAIT_WEIGHT = 0.5;             // a minute parked waiting for a window to open
const EXACT_UP_TO = 9;               // every order is tried up to this many stops

export const toMinutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function scoreOrder(order, minutes, stops, { startMinute = 540, serviceMinutes = SERVICE_MINUTES, end = null } = {}) {
  let at = 0, clock = startMinute, cost = 0;
  const late = [];
  for (const node of order) {
    const drive = minutes[at][node];
    const d = drive == null ? 600 : drive;          // no road found: only if nothing else will do
    clock += d; cost += d;
    const s = stops[node - 1] || {};
    const opens = toMinutes(s.windowStart);
    const closes = toMinutes(s.windowEnd);
    if (opens != null && clock < opens) { cost += (opens - clock) * WAIT_WEIGHT; clock = opens; }
    if (closes != null && clock > closes) {
      // A window that even driving straight there would miss is already broken: go soonish, but
      // do not tear the rest of the route apart to shave minutes off it.
      const lost = startMinute + (minutes[0][node] ?? 600) > closes;
      cost += (clock - closes) * (lost ? MISSED_WEIGHT : LATE_WEIGHT);
      late.push({ node, minutes: Math.round(clock - closes) });
    }
    clock += serviceMinutes;
    at = node;
  }
  if (end != null && order.length) cost += minutes[at][end] ?? 600;
  return { cost, late };
}

// Best order of `nodes`, keeping `pinned` (if given) first.
export function bestOrder(minutes, stops, nodes, options = {}, pinned = null) {
  const rest = nodes.filter((n) => n !== pinned);
  const full = (list) => (pinned ? [pinned, ...list] : list);
  const cost = (list) => scoreOrder(full(list), minutes, stops, options).cost;
  if (rest.length <= 1) return full(rest);

  if (rest.length <= EXACT_UP_TO) {
    let best = rest, bestCost = cost(rest);
    const walk = (head, left) => {
      if (!left.length) { const c = cost(head); if (c < bestCost - 1e-9) { best = head; bestCost = c; } return; }
      for (let i = 0; i < left.length; i++) walk([...head, left[i]], [...left.slice(0, i), ...left.slice(i + 1)]);
    };
    walk([], rest);
    return full(best);
  }

  // Longer runs: build by cheapest insertion (earliest promises first), then keep improving.
  const byPromise = [...rest].sort((a, b) => (toMinutes(stops[a - 1]?.windowEnd) ?? 1e9) - (toMinutes(stops[b - 1]?.windowEnd) ?? 1e9));
  let path = [];
  for (const n of byPromise) {
    let best = null, bestCost = Infinity;
    for (let i = 0; i <= path.length; i++) {
      const cand = [...path.slice(0, i), n, ...path.slice(i)];
      const c = cost(cand);
      if (c < bestCost) { best = cand; bestCost = c; }
    }
    path = best;
  }
  let current = cost(path);
  for (let improved = true; improved;) {
    improved = false;
    for (let i = 0; i < path.length; i++) {
      for (let j = 0; j < path.length; j++) {
        if (i === j) continue;
        const moved = [...path]; const [n] = moved.splice(i, 1); moved.splice(j, 0, n);
        const flipped = i < j ? [...path.slice(0, i), ...path.slice(i, j + 1).reverse(), ...path.slice(j + 1)] : null;
        for (const cand of [moved, flipped]) {
          if (!cand) continue;
          const c = cost(cand);
          if (c < current - 1e-9) { path = cand; current = c; improved = true; }
        }
      }
    }
  }
  return full(path);
}
