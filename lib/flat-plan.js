// Who is on the flat sales plan. Its own small module because three places ask:
// the commission figures, the older gross-profit cards (which must leave these
// reps out), and the invoice route (discount limit).
//
// Settings key `flat_commission_reps`: { "<rep key>": { name, startDate } }.
// Nobody is on the plan until an admin puts them on it, so shipping this changes
// nothing for the reps already working under their own written plans.
import { getSetting, setSetting } from './settings';
import { repKey, leadOwner } from './rep-match';
import { audit } from './audit';
import { query } from './db';

const KEY = 'flat_commission_reps';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class FlatPlanError extends Error {}

export async function flatReps() {
  const v = await getSetting(KEY, {});
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export async function enrolRep({ name, startDate }, by) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  const key = repKey(clean);
  if (!key) throw new FlatPlanError('Type the rep’s name, spelled as it appears on their invoices.');
  if (!DAY.test(startDate || '') || Number.isNaN(Date.parse(startDate))) throw new FlatPlanError('Give the start date.');
  const all = await flatReps();
  all[key] = { name: clean, startDate };
  await setSetting(KEY, all);
  await audit({ email: by }, { action: 'sales.flat_plan.add', entity: 'rep', entityId: key, summary: `${clean} put on the flat sales plan from ${startDate}` });
  return all[key];
}

export async function removeRep(name, by) {
  const key = repKey(name);
  const all = await flatReps();
  if (!all[key]) throw new FlatPlanError('That rep is not on the plan.');
  delete all[key];
  await setSetting(KEY, all);
  await audit({ email: by }, { action: 'sales.flat_plan.remove', entity: 'rep', entityId: key, summary: `${key} taken off the flat sales plan` });
  return { ok: true };
}

/**
 * The plan key for a signed-in person, or ''. By account name (exactly, or as an
 * unambiguous first name), else by the name stamped on invoices they raised —
 * the same matching the sales scorecard uses.
 */
export async function flatKeyFor(session) {
  const all = await flatReps();
  const keys = Object.keys(all);
  if (!session || !keys.length) return '';
  const name = repKey(session.name);
  if (name && all[name]) return name;
  const first = name ? leadOwner(name, keys) : '';
  if (first) return first;
  if (!session.email) return '';
  try {
    const { rows } = await query(
      `SELECT mode() WITHIN GROUP (ORDER BY created_by_name) AS n
         FROM invoices WHERE lower(created_by) = lower($1) AND COALESCE(created_by_name,'') <> ''`, [session.email]);
    const k = repKey(rows[0]?.n);
    return all[k] ? k : '';
  } catch { return ''; }
}
