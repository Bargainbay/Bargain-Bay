// What the sales-flow voice actions and jobs have in common (ideas 301-340).
import { hasDb, query } from './db';
import { getSetting } from './settings';
import { upsertCustomer } from './customers';
import { addTask } from './crm';
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { consentStatus } from './consent';
import { getReceptionistConfig } from './receptionist-log';
import { clean, cleanPhone } from './receptionist';
import { formatPhone, phoneKey } from './constants';

export const SWITCH = {
  callerTime: { key: 'sales_caller_time', label: 'Phone: tell a caller their arrival time today, from caller ID alone', audience: 'customer', defaultOn: false },
  addressText: { key: 'sales_address_text', label: 'Phone: text the store address when a caller says they are coming', audience: 'customer', defaultOn: false },
  badLine: { key: 'sales_bad_line', label: 'Phone: switch to text when the line is bad', audience: 'customer', defaultOn: false },
  holdText: { key: 'sales_hold_text', label: 'Phone: text the hold and deposit rules to a keen caller', audience: 'customer', defaultOn: false },
  eveningPhotos: { key: 'sales_evening_photos', label: 'Text the photos a caller asked for, the same evening', audience: 'customer', defaultOn: false },
  chase: { key: 'sales_chase_escalate', label: 'A second call for the same request is urgent, a third goes to the owner', audience: 'staff', defaultOn: true },
  changed: { key: 'sales_changed', label: 'Tell the rep when a price drops or a truck is going to their lead', audience: 'staff', defaultOn: true },
  expiring: { key: 'sales_quotes_expiring', label: 'Quotes about to expire, largest first', audience: 'office', defaultOn: true },
  cheaper: { key: 'sales_cheaper_match', label: '"Too expensive" leads: watch for a cheaper unit', audience: 'staff', defaultOn: true },
  arrivals: { key: 'sales_arrival_match', label: 'Match new arrivals to waiting leads each morning', audience: 'staff', defaultOn: true },
  trade: { key: 'sales_trade_updates', label: 'Remind reps to update landlords and contractors', audience: 'staff', defaultOn: true }
};

export const BY = 'phone receptionist';
export const yes = (v) => v === true || v === 'true';
export const callerOf = (b) => cleanPhone(b?.caller_phone);
export const fmt = (p) => { try { return p ? formatPhone(p) : ''; } catch { return p || ''; } };
export const label = (u) => [u.make, u.model, u.category].filter(Boolean).join(' ');
export const priceOf = (u) => Number(u.clientPrice ?? u.price) || 0;
export const dayOf = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
export const hourOf = (d) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(d));
export const addDays = (day, n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const weekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();
export const niceDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
export const clock = (t) => { const [h, m] = String(t).split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'a.m.' : 'p.m.'}`; };

export async function rows(sql, params) {
  if (!hasDb()) return [];
  try { return (await query(sql, params)).rows; } catch (e) { console.error('flow-sales', e.message); return []; }
}

export async function stock() {
  try { return await decorate(await getAvailable(), null); } catch (e) { console.error('flow-sales stock', e.message); return []; }
}

/** An opt-out is respected even for something they asked for. Unreadable means no text. */
export async function textBlocked(phone) {
  const key = phoneKey(phone || '');
  if (!key) return true;
  try { return (await consentStatus([key], 'sms')).get(key)?.basis === 'withdrawn'; }
  catch (e) { console.error('flow-sales consent', e.message); return true; }
}

/** One open follow-up per title per person. Returns true when it was added. */
export async function taskFor({ phone = '', email = '', name = '', title, note = '', owner = null, dueOn }) {
  const p = cleanPhone(phone);
  if (!hasDb() || (!p && !email)) return false;
  try {
    const customerId = await upsertCustomer({ phone: p || null, email: email || null, name: clean(name, 80) || null });
    if (!customerId) return false;
    const t = clean(title, 280);
    const open = await rows('SELECT 1 FROM customer_tasks WHERE customer_id=$1 AND title=$2 AND done_at IS NULL LIMIT 1', [customerId, t]);
    if (open.length) return false;
    await addTask({ customerId, title: t, note: [p && `Phone: ${fmt(p)}`, note].filter(Boolean).join('\n'), dueOn, ownerEmail: owner, createdBy: BY });
    return true;
  } catch (e) { console.error('flow-sales task', e.message); return false; }
}

// ---------------------------------------------------------------- who is free
export const FREE_KEY = 'flow_sales_free';

export async function freeReps(now = new Date()) {
  const marks = (await getSetting(FREE_KEY, null).catch(() => null)) || {};
  return Object.entries(marks).filter(([, until]) => new Date(until) > now).map(([email]) => email);
}

/** Reps who could actually ring back now: marked free, or on the clock and named in the receptionist settings. */
export async function repsOnNow(now = new Date()) {
  const free = await freeReps(now);
  const { reps } = await getReceptionistConfig();
  const sales = reps.length ? reps : String(process.env.SALES_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const clocked = sales.length ? await rows(
    `SELECT lower(e.email) AS email FROM staff_shifts s JOIN employees e ON e.id = s.employee_id
      WHERE s.ended_at IS NULL AND s.started_at > $2::timestamptz - interval '16 hours' AND lower(e.email) = ANY($1)`,
    [sales, now.toISOString()]) : [];
  return { free, on: [...new Set([...free, ...clocked.map((r) => r.email)])] };
}
