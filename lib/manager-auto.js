// The Manager's automatic jobs: the switches, the send ledger and the runner.
// What each job would send is in lib/manager-auto-plans.js; the list of jobs,
// their hours and their words are in lib/manager-auto-rules.js.
//
// Every message is CLAIMED in manager_auto_sends before it goes, so a second
// pass cannot send it again. A customer message that fails is not retried (a
// timeout can mean it was delivered); an owner or office one is. Nothing real
// goes out outside production, and a skipped send uses up nothing.
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { torontoToday, SERVICE_EMAIL } from './constants';
import { isProduction } from './environment';
import { JOBS, JOB_KEYS, SETTING_KEY, inHours, isDaytime } from './manager-auto-rules';
import { PLANS } from './manager-auto-plans';
import { AFTER_MONEY } from './manager-auto-money';
import { AFTER_TM } from './manager-next-team';
import { AFTER_CL } from './manager-third-clients';
import { AFTER_TV } from './manager-third-team';
import { AFTER_VD } from './manager-vac-day';
import { AFTER_C100 } from './manager-hundred';

const BY = 'manager@bargainbay.ca';

export async function ensureAutoSchema() {
  if (!hasDb()) return;
  await query(`CREATE TABLE IF NOT EXISTS manager_auto_sends (
    job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
    sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
}

export async function autoState() {
  const saved = (await getSetting(SETTING_KEY, null)) || {};
  return Object.fromEntries(JOB_KEYS.map((k) => {
    const s = saved[k] || {};
    // A customer job is on only if somebody saved exactly `true`.
    const on = JOBS[k].defaultOn ? s.on !== false : s.on === true;
    return [k, { key: k, ...JOBS[k], on, since: s.since || null }];
  }));
}

export async function setAutoJob(key, on, { now = new Date() } = {}) {
  if (!JOBS[key]) return { error: 'There is no automatic job by that name.' };
  const saved = (await getSetting(SETTING_KEY, null)) || {};
  const was = (await autoState())[key];
  // Switch-on time: reminders and lead replies never reach back past it.
  const since = on ? (was.on && was.since ? was.since : { date: torontoToday(now), at: now.toISOString() }) : null;
  await setSetting(SETTING_KEY, { ...saved, [key]: { on: !!on, since } });
  return { ok: true, key, on: !!on };
}

async function unsent(job, items) {
  if (!items.length) return items;
  const { rows } = await query('SELECT ref FROM manager_auto_sends WHERE job = $1 AND ref = ANY($2::text[])', [job, items.map((i) => i.ref)]);
  const done = new Set(rows.map((r) => r.ref));
  return items.filter((i) => !done.has(i.ref));
}

// His own alert: a text, plus a call when it is severe, and an email if neither
// went. Never depends on one channel.
async function alertOwner(item, io) {
  const { managerTarget } = await import('./manager-call');
  const to = await (io.target || managerTarget)();
  let texted = false; let called = false;
  if (to) {
    const sms = io.sms || (await import('./sms')).sendSms;
    texted = !!(await sms({ to, body: item.body }).catch(() => null))?.ok;
    if (item.severe) {
      const call = io.call || (await import('./manager-call')).startManagerCall;
      const scan = { issues: [{ key: `alert-${item.ref}`, area: 'delivery', severity: 'high', count: 1, title: item.speak, speak: item.speak, detail: item.speak, link: '/admin/dispatch' }], hidden: [] };
      called = !!(await call({ trigger: 'alert', scan }).catch(() => null))?.ok;
    }
  }
  if (texted || called) return { ok: true, via: [texted && 'text', called && 'call'].filter(Boolean).join(' and ') };
  const mail = io.mail || (await import('./email')).sendEmail;
  const r = await mail({ to: SERVICE_EMAIL, subject: `Urgent: ${item.speak.slice(0, 90)}`, html: `<p>${item.speak.replace(/[<>&]/g, '')}</p>` }).catch((e) => ({ ok: false, error: e?.message }));
  return r?.ok ? { ok: true, via: 'email' } : r;
}

async function deliver(item, io) {
  if (item.channel === 'owner') return alertOwner(item, io);
  if (item.channel === 'sms') {
    const sms = io.sms || (await import('./sms')).sendSms;
    return sms({ to: item.to, body: item.body });          // operations number
  }
  const mail = io.mail || (await import('./email')).sendEmail;
  return mail({ to: item.to, subject: item.subject, html: item.html, ...(item.brand ? { brand: item.brand } : {}), ...(item.headers ? { headers: item.headers } : {}) });
}

// What has to follow a message that went.
async function after(job, item) {
  if (AFTER_C100[job]) return AFTER_C100[job](item);
  if (AFTER_MONEY[job]) return AFTER_MONEY[job](item);
  if (AFTER_TM[job]) return AFTER_TM[job](item);
  if (AFTER_CL[job]) return AFTER_CL[job](item);
  if (AFTER_TV[job]) return AFTER_TV[job](item);
  if (AFTER_VD[job]) return AFTER_VD[job](item);
  if (job === 'markdown_proposal') await setSetting('manager_auto_markdown', { on: item.ref, units: item.units });
  if (job !== 'lead_reply') return;
  const { logLeadActivity, assignLead } = await import('./leads');
  if (!item.hasOwner) {
    const rep = (await (await import('./lead-chaser')).getChaser()).rep;
    if (rep) await assignLead(item.leadId, rep, BY);       // the five-minute lead pass then texts them
  }
  // A note, not a touch: the lead still counts as not called.
  await logLeadActivity(item.leadId, { kind: 'note', notes: `Automatic text sent: ${item.body}` }, { admin: true, email: BY, name: 'Manager (AI)' });
}

/**
 * Run one job. `dry` returns what it would send and writes and sends nothing,
 * whatever the switch or the hour. io = { sms, mail, call, target } test seams;
 * `force` skips the production check (tests only).
 */
export async function runAutoJob(key, { dry = false, now = new Date(), force = false, io = {}, deps = {} } = {}) {
  const job = JOBS[key];
  if (!job) return { job: key, error: 'unknown job' };
  if (!hasDb()) return { job: key, skipped: 'no database' };
  const state = (await autoState())[key];
  if (!dry) {
    if (!state.on) return { job: key, skipped: 'switched off' };
    if (!force && !isProduction()) return { job: key, skipped: 'not production' };
    if (!inHours(key, now)) return { job: key, skipped: 'outside its hours' };
    if (job.audience === 'customer' && !isDaytime(now)) return { job: key, skipped: 'night' };
  }
  await ensureAutoSchema();
  let items = await unsent(key, await PLANS[key]({ now, since: state.since, ...deps, dry }));
  // At night only the severe ones; the rest wait unclaimed until morning.
  if (key === 'owner_alert' && !dry && !isDaytime(now)) items = items.filter((i) => i.severe);
  if (dry) return { job: key, on: state.on, total: items.length, cap: job.cap, wouldSend: items.slice(0, job.cap).map(({ channel, to, body, subject, label, severe }) => ({ channel, to, subject, body, label, severe })) };

  const out = { job: key, sent: 0, failed: 0, skippedSends: 0, waiting: Math.max(0, items.length - job.cap) };
  for (const item of items.slice(0, job.cap)) {
    const claim = await query(
      `INSERT INTO manager_auto_sends (job, ref, sent_to, body) VALUES ($1,$2,$3,$4) ON CONFLICT (job, ref) DO NOTHING RETURNING ref`,
      [key, item.ref, String(item.to).slice(0, 200), String(item.body).slice(0, 2000)]);
    if (!claim.rows.length) continue;
    const r = await Promise.resolve(deliver(item, io)).catch((e) => ({ ok: false, error: e?.message }));
    if (r?.ok) {
      out.sent += 1;
      await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = $1 AND ref = $2`, [key, item.ref]);
      await after(key, item).catch((e) => console.error(`manager-auto ${key}: follow-up failed`, e?.message || e));
      continue;
    }
    const reason = String(r?.reason || r?.error || 'send failed').slice(0, 300);
    if (r?.skipped) out.skippedSends += 1; else out.failed += 1;
    if (r?.skipped || job.audience !== 'customer') await query('DELETE FROM manager_auto_sends WHERE job = $1 AND ref = $2', [key, item.ref]);
    else await query(`UPDATE manager_auto_sends SET status = 'failed', reason = $3 WHERE job = $1 AND ref = $2`, [key, item.ref, reason]);
    console.error(`manager-auto ${key}: not sent (${reason})`);
  }
  return out;
}

/** The scheduled pass: every job, each caught on its own. ok=false if one broke. */
export async function runManagerAuto(opts = {}) {
  const results = [];
  for (const key of JOB_KEYS) {
    try { results.push(await runAutoJob(key, opts)); }
    catch (e) {
      console.error(`manager-auto ${key} failed`, e?.message || e);
      results.push({ job: key, error: e?.message || 'failed' });
    }
  }
  const broke = results.filter((r) => r.error || (r.failed && JOBS[r.job].audience !== 'customer'));
  return { ok: !broke.length, results, ...(broke.length ? { error: broke.map((r) => `${r.job}: ${r.error || 'not sent'}`).join('; ') } : {}) };
}
