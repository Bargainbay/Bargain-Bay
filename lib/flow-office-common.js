// Shared by the office slice: settings, dates, and the only doors a message leaves through.
import { query } from './db';
import { getSetting, setSetting } from './settings';
import { phoneKey } from './constants';
import { isOn, onSince } from './flow-switches';
import { torontoHour, addDays } from './manager-auto-rules';
import { sendSms } from './sms';
import { sendEmail } from './email';
import { outbound } from './environment';
import { sendStaffText, staffByEmail } from './staff-texts';
import { consentStatus } from './consent';

const sw = (key, label, audience, defaultOn = true) => ({ key, label, audience, defaultOn: audience === 'customer' ? false : defaultOn });

export const SW = {
  angryAck: sw('office_angry_ack', 'Text back an angry message within minutes, with what happens next', 'customer'),
  ownerTold: sw('office_owner_told', 'Tell the client who owns their case and by when', 'customer'),
  twoDay: sw('office_two_day', 'Update the client every two days on an open case', 'customer'),
  partsDate: sw('office_parts_date', 'Send the client the date a part is due', 'customer'),
  decision: sw('office_decision_relay', 'Send the client the answer the same hour it is decided', 'customer'),
  fixedAsk: sw('office_fixed_ask', 'Ask the client whether it is fixed before the case closes', 'customer'),
  rebook: sw('office_rebook_text', 'Text the client when their stop is moved to another day', 'customer'),
  clientUpdates: sw('office_client_updates', 'Day-before window text to client companies’ customers', 'customer'),
  blockUnready: sw('office_block_unready', 'Refuse to assign a stop missing address, phone or window', 'office', false),
  chaseOwner: sw('office_chase_owner', 'Text the case owner before the next date', 'staff'),
  runSheet: sw('office_run_sheet', 'Text each crew their run sheet in the morning', 'staff', false),
  eveningChase: sw('office_evening_chase', 'Evening text to crews: stops left open and times missing', 'staff'),
  dutyList: sw('office_duty_list', 'Morning text to today’s person on duty: who is waiting', 'staff'),
  praise: sw('office_praise', 'Praise on the team board when someone meets every standard', 'staff', false),
  askOwner: sw('office_ask_owner', 'Text the owner a yes/no question from a case, with the facts', 'office'),
  twoPm: sw('office_2pm_text', '2pm text to the owner, only when something was missed', 'office'),
  overdueEmail: sw('office_overdue_email', 'Email the office when a case goes past its date', 'office'),
  endOfDay: sw('office_eod_report', 'Five-line end-of-day report', 'office', false),
  importCases: sw('office_import_cases', 'Open cases by itself from the phone, ratings, service calls and angry texts', 'office')
};

/** Tests swap these; unset means the real senders. */
export const io = { sms: null, email: null, staff: null, owner: null };

export const CONFIG_KEY = 'flow_office_config';
export const DEFAULTS = {
  goodwill: ['Free redelivery', 'Free haul-away of the old unit', 'Waive the install fee'],
  farDays: {},            // { 'oshawa': 'Tue' }
  noticeHours: 24,        // same-day requests need at least this much notice
  missedLeadCost: 0,      // dollars, set by the owner; 0 = not set
  lateStopCost: 0,
  duty: {},               // { Mon: 'someone@...' }
  backups: {},            // { '2026-12-15': { driverId: backupDriverId } }
  trials: [],             // [{ name, metric, start }]
  targets: { callbackMinutes: 30, leadsWaiting: 0, onTimePct: 90, timesPct: 95, overdueCases: 0 }
};
export async function config() {
  const c = (await getSetting(CONFIG_KEY, null)) || {};
  return { ...DEFAULTS, ...c, targets: { ...DEFAULTS.targets, ...(c.targets || {}) } };
}
export async function saveConfig(patch) {
  const next = { ...(await config()), ...patch };
  await setSetting(CONFIG_KEY, next);
  return next;
}

export const rows = async (sql, params) => (await query(sql, params)).rows;
export const hour = (now) => torontoHour(now);
export const weekday = (isoDay) => new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${isoDay}T12:00:00Z`));
export const niceDay = (isoDay) => new Date(`${String(isoDay).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
export { addDays };
export const clip = (s, n = 500) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

async function textBlocked(p) {
  try { return (await consentStatus([p], 'sms')).get(p)?.basis === 'withdrawn'; } catch { return true; }
}

async function claim(key, swKey, { caseId = null, jobId = null, phone = null, email = null, body = '' } = {}) {
  const r = await query(
    `INSERT INTO flow_office_sends (key, switch_key, case_id, job_id, to_phone, to_email, body) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (key) DO NOTHING RETURNING key`, [key, swKey, caseId, jobId, phone, email, clip(body, 1500)]);
  return !!r.rows[0];
}
// A send that never left (not configured) gives the claim back. One that failed
// stays claimed: a timeout can mean it was accepted, and once is the rule.
async function settle(key, r) {
  if (r?.ok) await query("UPDATE flow_office_sends SET status = 'sent' WHERE key = $1", [key]);
  else if (r?.skipped) await query('DELETE FROM flow_office_sends WHERE key = $1', [key]);
  else await query("UPDATE flow_office_sends SET status = 'failed' WHERE key = $1", [key]);
  return r?.ok ? 'sent' : 'not_sent';
}

/**
 * A transactional text to a customer. Off unless switched on, 9am-8pm Toronto, never for
 * something older than the switch, never to someone who texted STOP, never twice.
 */
export async function textCustomer({ sw: s, key, phone, body, eventAt, caseId, jobId, now = new Date() }) {
  if (!(await isOn(s))) return 'off';
  const since = await onSince(s.key);
  if (since && eventAt && new Date(eventAt) < new Date(since)) return 'before_switch';
  if (hour(now) < 9 || hour(now) >= 20) return 'night';
  const to = phoneKey(phone);
  if (!to) return 'no_phone';
  if (!io.sms && !outbound('sms').allowed) return 'not_here';
  if (await textBlocked(to)) return 'blocked';
  if (!await claim(key, s.key, { caseId, jobId, phone: to, body })) return 'already';
  return settle(key, await (io.sms || sendSms)({ to, body }).catch(() => ({ ok: false })));
}

/** A text to one of our own people, by email (their number comes from our records). */
export async function textStaff({ sw: s, key, email, phone, name, body, caseId, jobId }) {
  if (s && !(await isOn(s))) return 'off';
  const found = phone ? { name, email, phone, phoneKey: phoneKey(phone) } : await staffByEmail(email);
  if (!found?.phoneKey) return 'no_phone';
  if (!await claim(key, s?.key || 'staff', { caseId, jobId, phone: found.phoneKey, email: found.email, body })) return 'already';
  const send = io.staff || ((m) => sendStaffText({ ...m, kind: 'flow', sentBy: 'Office automations' }));
  const r = await send({ to: found, body }).catch(() => ({ ok: false }));
  return settle(key, { ok: r?.ok, skipped: r?.status === 'skipped' });
}

export async function emailOffice({ sw: s, key, to, subject, lines, caseId }) {
  if (!(await isOn(s))) return 'off';
  if (!await claim(key, s.key, { caseId, email: to, body: lines.join('\n') })) return 'already';
  const esc = (x) => String(x).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  return settle(key, await (io.email || sendEmail)({ to, subject, html: lines.map((l) => `<p>${esc(l)}</p>`).join('') }).catch(() => ({ ok: false })));
}

export async function textOwner({ sw: s, key, body }) {
  if (!(await isOn(s))) return 'off';
  const to = io.owner || await (await import('./manager-call')).managerTarget();
  if (!to) return 'no_phone';
  if (!await claim(key, s.key, { phone: to, body })) return 'already';
  return settle(key, await (io.sms || sendSms)({ to, body }).catch(() => ({ ok: false })));
}
