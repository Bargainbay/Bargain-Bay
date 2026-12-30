// Is the shop actually showing stock? Every 5 minutes (/api/cron/site-watch).
//
// Written after 2026-12-28..30: the database refused every request and the site showed zero
// products for over a day with nobody told. So NOTHING HERE MAY DEPEND ON THE DATABASE: the
// memory of what was last said is a Blob file, and the alert goes straight out by text and email.
//
// Not covered: a Vercel-wide outage stops this job too.
import { put, get } from '@vercel/blob';
import { query } from './db';
import { sendSms } from './sms';
import { sendEmail } from './email';
import { phoneKey, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';

const STATE_PATH = 'alerts/site-watch.json';
export const REPEAT_MS = 60 * 60 * 1000;

async function checkDatabase() {
  try {
    const { rows } = await query('SELECT count(*)::int AS n FROM products WHERE active = true');
    return rows[0]?.n > 0 ? null : 'The database has no products for sale.';
  } catch (e) {
    return `The database is refusing requests: ${String(e?.message || e).slice(0, 160)}`;
  }
}

async function checkShop() {
  try {
    const res = await fetch(`${SITE_URL}/shop`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!res.ok) return `The shop page answered with error ${res.status}.`;
    return /\/product\//.test(await res.text()) ? null : 'The shop page is showing no products.';
  } catch (e) {
    return `The shop page could not be loaded (${String(e?.message || e).slice(0, 120)}).`;
  }
}

async function findProblems() {
  return (await Promise.all([checkShop(), checkDatabase()])).filter(Boolean);
}

async function readState() {
  const res = await get(STATE_PATH, { access: 'private', useCache: false });
  if (!res) return null; // never run
  return JSON.parse(await new Response(res.stream).text());
}

async function writeState(state) {
  await put(STATE_PATH, JSON.stringify(state), { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/json' });
}

export async function notify(subject, lines) {
  const to = phoneKey(process.env.ALERT_SMS_TO || process.env.MANAGER_CALL_TO || '');
  const [sms, email] = await Promise.all([
    to ? sendSms({ to, body: [subject, ...lines].join('\n') }) : { ok: false, error: 'no phone number (ALERT_SMS_TO or MANAGER_CALL_TO)' },
    sendEmail({ to: SERVICE_EMAIL, subject, html: lines.map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('') })
  ]);
  return { sms: !!sms?.ok, email: !!email?.ok, errors: [sms?.error || sms?.reason, email?.error || email?.reason].filter(Boolean) };
}

/** Pure: what to say, given what was found and what was last said. */
export function decide({ problems, state, now }) {
  if (problems.length) {
    const due = !state?.down || now - state.lastAlert >= REPEAT_MS;
    return { say: due ? 'down' : null, next: { down: true, since: state?.down ? state.since : now, lastAlert: due ? now : state.lastAlert } };
  }
  return { say: state?.down ? 'up' : state ? null : 'on', next: { down: false } };
}

export async function runSiteWatch(deps = {}) {
  const {
    check = findProblems, read = readState, write = writeState, send = notify,
    now = Date.now(), wait = () => new Promise((r) => setTimeout(r, 20000))
  } = deps;

  let problems = await check();
  if (problems.length) { await wait(); problems = await check(); } // one blip is not an outage

  let state = null;
  let remembered = true;
  try { state = await read(); } catch (e) { remembered = false; console.error('site watch: state unreadable', e?.message); }

  let { say, next } = decide({ problems, state, now });
  // With no memory, a real outage is still reported, but only once an hour.
  if (!remembered) say = problems.length && new Date(now).getUTCMinutes() < 5 ? 'down' : null;

  let sent = null;
  if (say === 'down') sent = await send('BARGAIN BAY SITE PROBLEM', [...problems, `Check: ${SITE_URL}/shop`]);
  if (say === 'up') sent = await send('Bargain Bay is back', ['The shop is showing products again.']);
  if (say === 'on') sent = await send('Bargain Bay site alert is on', ['This is a test. You will get a text and an email like this if the shop stops showing products.']);
  if (say) console.log('site watch:', say, JSON.stringify(sent));

  // Nothing got through: keep the old memory so the next run tries again.
  if (sent && !sent.sms && !sent.email) return { ok: false, error: `alert not delivered: ${sent.errors.join('; ')}`, problems };
  if (remembered) { try { await write(next); } catch (e) { console.error('site watch: state not saved', e?.message); } }
  return { ok: true, problems, said: say, sent };
}
