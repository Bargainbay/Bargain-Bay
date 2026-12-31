// What changed on a driver's today and tomorrow since their phone last looked:
// a stop added, altered or taken away by the office. What the driver does
// themselves (statuses, ticks, photos) is not a change.
import { createHash } from 'node:crypto';
import { driverJobs } from './driver-jobs.js';

const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

const nextDay = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

export function stateOf(day) {
  const jobs = {};
  for (const s of [...day.stops, ...day.tomorrow]) {
    jobs[s.id] = {
      n: s.jobNumber,
      d: s.jobDate,
      h: hash([s.type, s.jobDate, s.windowStart, s.windowEnd, s.customerName, s.phone, s.address, s.city, s.postal,
        s.pickupAddress, s.pickupCity, s.pickupPostal, s.pickupCompany, s.pickupName, s.pickupPhone, s.notes,
        s.shipmentType, s.services, s.collectCash, s.collectCashNote,
        (s.items || []).map((i) => [i.description, i.sku, i.qty])]),
      s: s.seq ?? null
    };
  }
  return { v: 1, from: day.today, to: nextDay(day.today), jobs };
}

// No earlier state is a first look: nothing to report.
export function diffStates(before, after) {
  const out = { added: [], changed: [], removed: [], reordered: false };
  if (!before || before.v !== 1 || typeof before.jobs !== 'object' || !before.jobs) return out;
  for (const [id, job] of Object.entries(after.jobs)) {
    const was = before.jobs[id];
    // A day that has only just come into view (midnight) is not news.
    if (!was) { if (job.d <= before.to) out.added.push(job.n); continue; }
    if (was.h !== job.h) out.changed.push(job.n);
    else if (was.s !== job.s) out.reordered = true;
  }
  for (const [id, was] of Object.entries(before.jobs)) {
    // Yesterday's stops leaving the screen are not news either.
    if (was && !after.jobs[id] && was.d >= after.from) out.removed.push(was.n);
  }
  return out;
}

// The words for a lock screen: job numbers, never a customer's name or address.
export function wording({ added, changed, removed, reordered }) {
  const list = (label, jobs) => (jobs.length
    ? `${label}: ${jobs.slice(0, 4).join(', ')}${jobs.length > 4 ? ` and ${jobs.length - 4} more` : ''}` : '');
  const parts = [list('Added', added), list('Changed', changed), list('Removed', removed)].filter(Boolean);
  if (!parts.length && reordered) parts.push('The order of your stops changed');
  if (!parts.length) return null;
  const total = added.length + changed.length + removed.length;
  return {
    title: total === 1 ? (added.length ? 'New stop' : removed.length ? 'A stop was removed' : 'A stop was changed') : 'Your stops changed',
    body: parts.join('. ')
  };
}

export async function changesFor(userId, before) {
  const state = stateOf(await driverJobs(userId));
  return { state, message: wording(diffStates(before, state)) };
}
