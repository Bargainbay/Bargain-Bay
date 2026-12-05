// The arithmetic of the Manager's ten habits. NO imports: tests and screens read it.
export const SCORE_METRICS = [
  { key: 'sales', label: 'Sales before tax', money: true },
  { key: 'profit', label: 'Gross profit on staff sales', money: true },
  { key: 'orders', label: 'Orders' },
  { key: 'stops', label: 'Delivery stops done' },
  { key: 'failed', label: 'Failed stops', lower: true },
  { key: 'leads', label: 'New leads' },
  { key: 'quotes', label: 'Quotes written' },
  { key: 'overdue', label: 'Money overdue', money: true, lower: true, now: true },
  { key: 'listed', label: 'Units on sale', now: true }
];
export const metricOf = (k) => SCORE_METRICS.find((m) => m.key === k) || null;

// Against his target when he has set one, otherwise against the four weeks before.
export function scoreLine(m, { value, usual = null, target = null, owner = null }) {
  const bar = target ?? usual;
  let colour = 'grey';
  if (value != null && bar != null) {
    const ok = m.lower ? value <= bar : value >= bar;
    const near = m.lower ? value <= bar * 1.15 + 0.5 : value >= bar * 0.85;
    colour = ok ? 'green' : near ? 'amber' : 'red';
  }
  return { key: m.key, label: m.label, money: !!m.money, value, usual, target, owner, colour };
}

const c = (v) => Math.round(v);
// 13 weeks from what the bank actually did. Not a promise: a straight run of the recent
// average, a slow case with money in 20% lower, and the first week each goes under the floor.
export function cashProjection({ start, weeklyIn, weeklyOut, weeks = 13, floor = 0 }) {
  const rows = []; let base = start; let slow = start;
  for (let w = 1; w <= weeks; w += 1) {
    base += weeklyIn - weeklyOut; slow += weeklyIn * 0.8 - weeklyOut;
    rows.push({ week: w, expected: c(base), slow: c(slow) });
  }
  const under = (k) => rows.find((r) => r[k] < floor)?.week || null;
  return { start: c(start), weeklyIn: c(weeklyIn), weeklyOut: c(weeklyOut), weeklyNet: c(weeklyIn - weeklyOut), floor, rows,
    firstWeekShort: under('expected'), firstWeekShortIfSlow: under('slow') };
}

// Money moved between our own accounts is neither earned nor spent: drop equal and opposite pairs on one day.
export function dropOwnTransfers(lines) {
  const open = new Map(); const gone = new Set();
  lines.forEach((l, i) => {
    if (!/transfer/i.test(l.category || '')) return;
    const k = `${l.date}|${Math.abs(Math.round(l.amount * 100))}`;
    const other = (open.get(k) || []).find((j) => !gone.has(j) && Math.sign(lines[j].amount) !== Math.sign(l.amount) && lines[j].account !== l.account);
    if (other !== undefined) { gone.add(i); gone.add(other); return; }
    open.set(k, [...(open.get(k) || []), i]);
  });
  return lines.filter((_, i) => !gone.has(i));
}

export const LADDER = [[120, 0.30], [90, 0.20], [60, 0.10], [45, 0.05]];
// The markdown a unit's age earns off its tracker price, never under cost + 10%. Proposes only.
export function ladderPrice({ price, trackerPrice = price, cost, age }) {
  const step = LADDER.find(([d]) => age >= d);
  if (!step || !(price > 0) || !(cost > 0)) return null;
  const floor = Math.ceil((cost * 1.1) / 10) * 10;
  const to = Math.max(floor, Math.round((trackerPrice * (1 - step[1])) / 10) * 10);
  return to <= price - 10 ? { to, step: step[0], cutPct: Math.round(step[1] * 100) } : null;
}

// "4", "5 great job", "2 - dented". Anything else is not a rating.
export function ratingFrom(body) {
  const m = /^\s*([1-5])(?!\d)\s*(?:\/\s*5)?[\s.,!:;-]*(.*)$/s.exec(String(body || ''));
  return m ? { score: Number(m[1]), comment: m[2].trim().slice(0, 300) } : null;
}
export const BAD_SCORE = 3;
export const LEAD_MINUTES = 5;
export const LEAD_ESCALATE_MINUTES = 30;
