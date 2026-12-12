// Twenty team and marketing ideas (61-80), inside the Manager.
//
// TWO tools. `people_look` only reads. `people_do` writes, after a yes.
//
// Rules that must hold:
//   · Staff are texted or emailed; a customer never is, and nothing here moves
//     money, price or stock, or publishes or pauses anything.
//   · Only what was recorded is reported. Instagram, Facebook messages and
//     Marketplace cannot be read, so those lists hold what somebody noted.
//   · No cost or profit is returned. A creator's quoted rate goes to the owner only.
//   · What was noted lives in the shared table (lib/manager-hundred-store.js),
//     kinds beginning h-people_.
//
// Do NOT import manager-auto* or manager-tools.js from here: they merge these in.
import { query, hasDb } from './db';
import { keep, kept, forget, ensureStore } from './manager-hundred-store';
import { findStaff, sendStaffText } from './staff-texts';
import { saveEmployee } from './team-clock';
import { SALE } from './analytics';
import { torontoToday, money, phoneKey, SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';

const REPORTS = ['no_phone', 'sales_cover', 'time_off', 'good_days', 'not_using_me', 'slowdowns',
  'post_today', 'email_photos', 'creators', 'instagram_followups', 'post_messages', 'offer_plan'];
const ACTIONS = ['save_phone', 'send_checklist', 'add_time_off', 'remove_time_off', 'praise', 'note_slowdown',
  'log_contact', 'note_post_message', 'read_marketing_report'];
const ROLES = ['driver', 'sales', 'warehouse', 'tech'];
const CONTACT_STATUS = ['messaged', 'replied', 'agreed', 'declined'];
const BY = 'manager@bargainbay.ca';
const OPEN_HOUR = 10;          // the warehouse is open 10 to 8, Toronto
const CLOSE_HOUR = 20;
const FOLLOW_UP_DAYS = 3;
const REPORT_FRESH_HOURS = 30;

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });

export const TOOLS = [
  {
    name: 'people_look',
    description: 'Read only, team and marketing. Use when he asks: who has no phone number; is anyone on sales now; time off and clashes; who had a good day; who is not using you; what slowed people down; what to post today; which units would show no photo in an email; creator replies and rates; Instagram follow-ups due; which posts brought messages; what to offer next month.',
    input_schema: S({
      report: { type: 'string', enum: REPORTS }, day: str('good_days: YYYY-MM-DD, default yesterday.'),
      skus: { type: 'array', items: { type: 'string' }, description: 'email_photos: only these units.' }
    }, ['report'])
  },
  {
    name: 'people_do',
    description: 'After a yes. save_phone (staff, owner only); send_checklist (text a new hire their first week); add_time_off / remove_time_off; praise (text whoever had a good day); note_slowdown; log_contact (creator or Instagram: messaged, replied, agreed, declined, rate); note_post_message (a buyer wrote because of a post); read_marketing_report (pull the morning report from its Drive folder).',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS },
      who: str('Staff name, or the creator / account.'), phone: str('save_phone.'),
      role: { type: 'string', enum: ROLES }, from: str('Time off first day YYYY-MM-DD.'), to: str('Time off last day.'),
      day: str('praise: which day.'), note: str('His words only.'),
      platform: str('log_contact: instagram, tiktok, youtube, facebook.'),
      status: { type: 'string', enum: CONTACT_STATUS }, rate: str('What they quoted, only if said.'),
      post: str('note_post_message: post number, SKU or which post.')
    }, ['action'])
  }
];
export const NAMES = new Set(TOOLS.map((t) => t.name));
export const GATED = new Set(['people_do']);

export const JOBS = {
  'h-people_ask_phone': { label: 'Ask staff who clocked in with no mobile number on file for one', audience: 'staff', defaultOn: false, hours: [9, 20], cap: 10 },
  'h-people_sales_cover': { label: 'Open, and nobody on sales is clocked in', audience: 'office', defaultOn: false, hours: [11, 19], cap: 1 },
  'h-people_praise': { label: 'Morning: text the person who had a good day yesterday', audience: 'staff', defaultOn: false, hours: [9, 12], cap: 10 },
  'h-people_monthly_ask': { label: 'Monthly: ask each person what slowed them down', audience: 'staff', defaultOn: false, hours: [10, 15], cap: 30 },
  'h-people_post_today': { label: 'Morning: units to post today, cheapest first', audience: 'owner', defaultOn: false, hours: [8, 11], cap: 1 },
  'h-people_followups': { label: 'Instagram messages with no reply after three days', audience: 'office', defaultOn: false, hours: [10, 15], cap: 1 },
  'h-people_marketing_report': { label: 'Read the morning marketing report from its Drive folder', audience: 'owner', defaultOn: false, hours: [8, 13], cap: 1 }
};

// ── Small helpers ───────────────────────────────────────────────────────────
class Plain extends Error {}
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const fold = (v) => text(v).toLowerCase().replace(/[^a-z0-9]/g, '');
const first = (n) => text(n).split(/\s+/)[0] || 'there';
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${text(d)}T12:00:00Z`));
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400_000);
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const torontoHour = (d) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' }).format(d));
const all = async (sql, params) => (await query(sql, params)).rows;
const emails = (v) => String(v || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
const realEmail = (e) => /^\S+@\S+\.\S+$/.test(text(e)) && !/@drivers\.bargainbay\.ca$/i.test(e);
const answer = (say, rows = [], extra = {}, cap = 10) => ({ say, rows: rows.slice(0, cap), ...(rows.length > cap ? { more: rows.length - cap } : {}), ...extra });
const item = (ref, to, subject, lines) => ({
  ref, channel: 'email', to, subject, label: subject, body: lines.join('\n'),
  html: `<p>${lines.map(esc).join('<br>')}</p>`
});
const textItem = (ref, staff, body, nudge, subject) => ({ ref, channel: 'sms', to: staff.phoneKey, label: `${staff.name}: ${nudge}`, body, staff, nudge, subject });

async function oneStaff(who) {
  if (text(who).length < 2) throw new Plain('Which person?');
  const { matches } = await findStaff(who);
  if (!matches.length) throw new Plain(`I have nobody on staff called ${text(who)}.`);
  if (matches.length > 1) throw new Plain(`Which one: ${matches.map((m) => m.name).join(', ')}?`);
  return matches[0];
}

// Everybody who works here: active employees and drivers, one row per person.
async function team() {
  const staff = await all(`SELECT e.id, e.email, e.name, e.phone, e.role_label, u.id AS user_id, u.phone AS user_phone, COALESCE(u.is_driver, false) AS driver
      FROM employees e LEFT JOIN users u ON lower(u.email) = lower(e.email) WHERE e.active = true`);
  const drivers = await all(`SELECT u.id AS user_id, u.email, u.name, u.phone AS user_phone FROM users u
      WHERE u.is_driver = true AND NOT EXISTS (SELECT 1 FROM employees e WHERE lower(e.email) = lower(u.email))`);
  const { listStaffAccess } = await import('./staff');
  const granted = new Set((await listStaffAccess({ includeRevoked: false })).filter((g) => /^sales/.test(g.role)).map((g) => text(g.email).toLowerCase()));
  return [
    ...staff.map((r) => ({ employeeId: r.id, userId: r.user_id, email: text(r.email).toLowerCase(), name: r.name || r.email, phoneKey: phoneKey(r.phone || r.user_phone), role: r.role_label || '', driver: r.driver, granted: granted.has(text(r.email).toLowerCase()) })),
    ...drivers.map((r) => ({ employeeId: null, userId: r.user_id, email: text(r.email).toLowerCase(), name: r.name || r.email, phoneKey: phoneKey(r.user_phone), role: 'driver', driver: true }))
  ];
}
const groupOf = (p) => (p.driver || /driv|deliver/i.test(p.role) ? 'driver' : isSalesPerson(p) ? 'sales' : text(p.role).toLowerCase() || 'other');
const isSalesPerson = (p) => emails(process.env.SALES_EMAILS).includes(p.email) || !!p.granted || /sales/i.test(p.role);

// ── 61. Staff with no phone number ──────────────────────────────────────────
const noPhone = async () => (await team()).filter((p) => !p.phoneKey);

/** For the clock-in screen: the sentence to show this person, or null. */
export async function phoneAskAtClockIn(employee) {
  if (!hasDb() || !employee?.email) return null;
  const me = (await team()).find((p) => p.email === text(employee.email).toLowerCase());
  return me && !me.phoneKey ? 'We have no mobile number for you. Please give it to the office.' : null;
}

async function noPhoneReport() {
  const list = await noPhone();
  return answer(list.length ? `${plural(list.length, 'person', 'people')} with no mobile number on file.` : 'Everybody has a mobile number on file.',
    list.map((p) => p.name), list.length ? { next: 'Tell me the number and I will save it.' } : {});
}

async function planSavePhone(input, ctx) {
  if (ctx.caller !== 'Owner') throw new Plain('Only the owner, on his own line, can change a staff number.');
  const who = await oneStaff(input.who);
  const phone = text(input.phone, 30);
  if (!phoneKey(phone)) throw new Plain('That is not a phone number I can use.');
  const [e] = await all('SELECT email, hourly_rate FROM employees WHERE lower(email) = $1 AND active = true', [who.email]);
  if (!e) throw new Plain(`${who.name} is not on the clock-in list. A driver's number is changed on the roster under Dispatch.`);
  return {
    verb: `save ${phone} as the mobile number for ${who.name}`,
    run: async () => {
      // The rate is passed back unchanged: saveEmployee writes whatever it is given.
      await saveEmployee({ email: e.email, phone, hourlyRate: e.hourly_rate }, BY);
      return { line: `saved the number for ${who.name}`, detail: { email: e.email } };
    }
  };
}

async function askPhoneJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const missing = new Map((await noPhone()).filter((p) => p.employeeId && realEmail(p.email)).map((p) => [p.employeeId, p]));
  if (!missing.size) return [];
  const rows = await all(`SELECT DISTINCT employee_id FROM staff_shifts WHERE (started_at AT TIME ZONE 'America/Toronto')::date = $1::date`, [today]);
  return rows.filter((r) => missing.has(r.employee_id)).map((r) => {
    const p = missing.get(r.employee_id);
    return item(`${p.employeeId}:${today.slice(0, 7)}`, p.email, 'Your mobile number', [`Hi ${first(p.name)}, we have no mobile number for you. Please give it to the office, or reply to this email with it.`]);
  });
}

// ── 63. A new hire's first week, sent to them ───────────────────────────────
async function planChecklist(input) {
  const who = await oneStaff(input.who);
  const role = ROLES.includes(input.role) ? input.role : null;
  if (!role) throw new Plain('Which role: driver, sales, warehouse or tech?');
  if (!who.phoneKey) throw new Plain(`${who.name} has no mobile number on file.`);
  const { runToolCO } = await import('./manager-brain-company');
  const r = await runToolCO('company_insight', { report: 'trainer', role }, { caller: 'Owner' });
  const days = (r?.rows || []).filter((x) => /^Day \d+:/.test(x));
  if (!days.length) throw new Plain('I could not read the first-week list.');
  const body = `Hi ${first(who.name)}, welcome. Your first week:\n${days.join('\n')}`.slice(0, 1500);
  return {
    verb: `text ${who.name} the ${days.length}-day ${role} first-week checklist`,
    run: async (ctx) => {
      const sent = await (ctx.sendStaff || sendStaffText)({ to: who, body, kind: 'nudge', nudge: 'first_week', subject: role, sentBy: 'Manager (AI)' });
      if (!sent?.ok) throw new Plain(`The text did not go: ${sent?.reason || 'unknown reason'}.`);
      return { line: `texted ${who.name} the first week`, detail: { role } };
    }
  };
}

// ── 66. Nobody on sales ─────────────────────────────────────────────────────
export async function salesCover({ now = new Date() } = {}) {
  const sales = (await team()).filter((p) => p.employeeId && isSalesPerson(p));
  const hour = torontoHour(now);
  const open = hour >= OPEN_HOUR && hour < CLOSE_HOUR;
  if (!sales.length) return { judged: false, open, why: 'No sales person is on the clock-in list, so I cannot tell who is covering sales.' };
  const rows = await all(`SELECT employee_id, ended_at FROM staff_shifts WHERE employee_id = ANY($1) AND started_at > $2::timestamptz - interval '14 days' AND started_at <= $2::timestamptz`,
    [sales.map((p) => p.employeeId), now.toISOString()]);
  if (!rows.length) return { judged: false, open, why: 'No sales person has clocked in for two weeks, so the clock does not show who is covering sales.' };
  const inNow = new Set(rows.filter((r) => !r.ended_at).map((r) => r.employee_id));
  const today = torontoToday(now);
  const off = (await timeOff()).filter((t) => t.from <= today && t.to >= today && sales.some((p) => p.email === t.email)).map((t) => t.who);
  return { judged: true, open, on: sales.filter((p) => inNow.has(p.employeeId)).map((p) => p.name), off };
}

async function salesCoverReport(input, ctx) {
  const c = await salesCover({ now: nowOf(ctx) });
  if (!c.judged) return answer(c.why);
  const say = c.on.length ? `${c.on.join(' and ')} ${c.on.length === 1 ? 'is' : 'are'} clocked in on sales.`
    : c.open ? 'We are open and nobody on sales is clocked in.' : 'We are closed and nobody on sales is clocked in.';
  return answer(say, c.off.map((w) => `${w} is recorded off today`), { note: 'From the clock only. There is no rota, so I cannot warn about a later shift.' });
}

async function salesCoverJob({ now = new Date() } = {}) {
  const c = await salesCover({ now });
  if (!c.judged || !c.open || c.on.length) return [];
  return [item(torontoToday(now), SERVICE_EMAIL, 'Nobody on sales is clocked in', [
    'We are open and no sales person is clocked in.', ...(c.off.length ? [`Recorded off today: ${c.off.join(', ')}.`] : [])])];
}

// ── 67. Time off ────────────────────────────────────────────────────────────
async function timeOff() {
  return (await kept('h-people_off')).map((r) => ({ ref: r.ref, ...r.data })).sort((a, b) => a.from.localeCompare(b.from));
}
const span = (t) => (t.from === t.to ? t.from : `${t.from} to ${t.to}`);
const overlap = (a, b) => a.from <= b.to && b.from <= a.to;

async function clashesFor(entry, others, today) {
  const out = others.filter((o) => o.ref !== entry.ref && o.group === entry.group && o.email !== entry.email && overlap(o, entry))
    .map((o) => `${entry.who} and ${o.who} are both ${entry.group}, both off ${entry.from > o.from ? entry.from : o.from}`);
  if (entry.userId) {
    const [r] = await all(`SELECT count(*)::int AS n FROM jobs WHERE (driver_id = $1 OR driver2_id = $1) AND job_date BETWEEN $2::date AND $3::date
        AND status NOT IN ('cancelled','done','failed')`, [entry.userId, entry.from > today ? entry.from : today, entry.to]);
    if (r.n) out.push(`${entry.who} still has ${plural(r.n, 'stop')} booked while off (${span(entry)})`);
  }
  return out;
}

async function timeOffReport(input, ctx) {
  const today = todayOf(ctx);
  const list = (await timeOff()).filter((t) => t.to >= today);
  const clashes = [];
  for (const [i, t] of list.entries()) clashes.push(...await clashesFor(t, list.slice(i + 1), today));
  return answer(list.length ? `${plural(list.length, 'time off entry', 'time off entries')} coming up, ${clashes.length ? plural(clashes.length, 'clash', 'clashes') : 'no clashes'}.` : 'No time off is recorded from today on.',
    list.map((t) => `${t.who}: ${span(t)}${t.note ? `, ${t.note}` : ''}`), { clashes: clashes.slice(0, 8), note: 'Only requests you have given me.' });
}

async function planAddOff(input, ctx) {
  const who = await oneStaff(input.who);
  const today = todayOf(ctx);
  const from = text(input.from);
  const to = text(input.to) || from;
  if (!isDay(from) || !isDay(to) || to < from) throw new Plain('Which days, first and last?');
  if (to < today) throw new Plain('Those days have already gone.');
  const person = (await team()).find((p) => p.email === who.email);
  const entry = { ref: `${who.email || fold(who.name)}:${from}`, who: who.name, email: who.email, userId: person?.driver ? person.userId : null, group: person ? groupOf(person) : 'other', from, to, note: text(input.note, 160) };
  const clashes = await clashesFor(entry, await timeOff(), today);
  return {
    verb: `record ${who.name} off ${span(entry)}${clashes.length ? `. Clash: ${clashes.join('; ')}` : ''}. Nothing is sent to them`,
    run: async () => {
      const { ref, ...data } = entry;
      await keep('h-people_off', ref, data, BY);
      return { line: `recorded ${who.name} off ${span(entry)}${clashes.length ? `. ${clashes.join('; ')}` : ''}`, detail: data };
    }
  };
}

async function planRemoveOff(input, ctx) {
  const today = todayOf(ctx);
  const hits = (await timeOff()).filter((t) => t.to >= today && fold(t.who).includes(fold(input.who)) && (!isDay(input.from) || t.from === input.from));
  if (!text(input.who) || !hits.length) throw new Plain('I have no time off recorded for that person.');
  if (hits.length > 1) throw new Plain(`Which one: ${hits.map((t) => `${t.who} ${span(t)}`).join('; ')}?`);
  return {
    verb: `take out ${hits[0].who}'s time off ${span(hits[0])}`,
    run: async () => { await forget('h-people_off', hits[0].ref); return { line: `removed ${hits[0].who}'s time off`, detail: { ref: hits[0].ref } }; }
  };
}

// ── 68. A good day, said to the person ──────────────────────────────────────
export async function goodDays({ day }) {
  const out = [];
  const drivers = await all(
    `SELECT u.email, COALESCE(NULLIF(u.name,''), u.email) AS name,
            count(*) FILTER (WHERE j.status = 'done')::int AS done, count(*) FILTER (WHERE j.status = 'failed')::int AS failed,
            count(*) FILTER (WHERE j.status NOT IN ('done','failed','cancelled'))::int AS open
       FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.driver2_id WHERE j.job_date = $1::date GROUP BY u.id, u.email, u.name`, [day]);
  for (const d of drivers.filter((d) => d.done >= 3 && !d.failed && !d.open)) {
    out.push({ who: d.name, lookup: d.email, why: `all ${d.done} stops done, none missed` });
  }
  const reps = await all(
    `SELECT lower(btrim(o.sales_rep)) AS rep, max(o.sales_rep) AS name, (o.created_at AT TIME ZONE 'America/Toronto')::date::text AS day,
            COALESCE(sum(o.total - COALESCE(o.hst,0)),0)::float AS v
       FROM orders o WHERE ${SALE('o')} AND COALESCE(btrim(o.sales_rep),'') <> ''
        AND (o.created_at AT TIME ZONE 'America/Toronto')::date BETWEEN $1::date - 27 AND $1::date GROUP BY 1, 3`, [day]);
  for (const r of reps.filter((r) => r.day === day && r.v > 0)) {
    const before = reps.filter((x) => x.rep === r.rep && x.day !== day);
    if (before.length >= 3 && before.every((x) => x.v < r.v)) out.push({ who: r.name, lookup: r.name, why: 'best selling day in four weeks' });
  }
  return out;
}

// Good days matched to one staff member with a number, not already praised.
async function praiseTargets(day, who = '') {
  const send = []; const held = [];
  const done = new Set((await all(`SELECT to_phone FROM staff_texts WHERE nudge = 'praise' AND subject = $1 AND status = 'sent'`, [day])).map((r) => r.to_phone));
  for (const g of await goodDays({ day })) {
    if (who && !fold(g.who).includes(fold(who))) continue;
    const { matches } = await findStaff(g.lookup);
    const staff = matches.length === 1 ? matches[0] : null;
    if (!staff?.phoneKey) held.push(`${g.who}: ${staff ? 'no mobile number' : 'not one person on the staff list'}`);
    else if (!done.has(staff.phoneKey) && !send.some((s) => s.staff.phoneKey === staff.phoneKey)) send.push({ ...g, staff });
  }
  return { send, held };
}
const praiseText = (g, day, today) => `Hi ${first(g.staff.name)}, good work ${day === addDays(today, -1) ? 'yesterday' : `on ${day}`}: ${g.why}. Thank you.`;
const praiseDay = (input, ctx) => (isDay(input.day) ? input.day : addDays(todayOf(ctx), -1));

async function goodDaysReport(input, ctx) {
  const day = praiseDay(input, ctx);
  const list = await goodDays({ day });
  return answer(list.length ? `${plural(list.length, 'good day')} on ${day}.` : `Nothing on record for ${day} stands out.`,
    list.map((g) => `${g.who}: ${g.why}`), { note: 'Drivers: three or more stops, none missed. Sales: their best day in four weeks. Workshop work is not judged here.' });
}

async function planPraise(input, ctx) {
  const day = praiseDay(input, ctx);
  const t = await praiseTargets(day, text(input.who));
  if (!t.send.length) throw new Plain(t.held.length ? `Nobody to text. ${t.held.join('; ')}.` : 'Nobody is waiting to be thanked for that day.');
  const today = todayOf(ctx);
  return {
    verb: `text ${t.send.map((g) => `${g.staff.name}: "${praiseText(g, day, today)}"`).join(' and ')}`,
    run: async () => {
      const sent = []; const not = [...t.held];
      for (const g of t.send) {
        const r = await (ctx.sendStaff || sendStaffText)({ to: g.staff, body: praiseText(g, day, today), kind: 'nudge', nudge: 'praise', subject: day, sentBy: 'Manager (AI)' });
        if (r?.ok) sent.push(g.staff.name); else not.push(`${g.staff.name}: ${r?.reason || 'did not send'}`);
      }
      if (!sent.length) throw new Plain(`No text went. ${not.join('; ')}.`);
      return { line: `thanked ${sent.join(', ')}${not.length ? `. Not sent: ${not.join('; ')}` : ''}`, detail: { day } };
    }
  };
}

async function praiseJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const day = addDays(today, -1);
  return (await praiseTargets(day)).send.map((g) => textItem(`${day}:${g.staff.phoneKey}`, g.staff, praiseText(g, day, today), 'praise', day));
}

// ── 69. Who has not used the Manager ────────────────────────────────────────
async function notUsing(input, ctx) {
  const { ensureAssistantSchema } = await import('./assistant/store');
  await ensureAssistantSchema();
  const rows = await all(`SELECT t.person_key, max(m.at) AS last FROM assistant_messages m JOIN assistant_threads t ON t.id = m.thread_id WHERE m.role = 'user' GROUP BY 1`);
  const last = new Map(rows.map((r) => [r.person_key, new Date(r.last)]));
  const cutoff = nowOf(ctx).getTime() - 7 * 86400_000;
  const list = (await team()).map((p) => {
    const keys = [p.userId && `user:${p.userId}`, `rsops:${text(p.name).toLowerCase()}`, `rsops:${first(p.name).toLowerCase()}`].filter(Boolean);
    const at = keys.map((k) => last.get(k)).filter(Boolean).sort((a, b) => b - a)[0] || null;
    return { name: p.name, at };
  }).filter((p) => !p.at || p.at.getTime() < cutoff);
  return answer(list.length ? `${plural(list.length, 'person has', 'people have')} not used the team assistant in a week.` : 'Everybody has used the team assistant this week.',
    list.map((p) => `${p.name}: ${p.at ? `last on ${torontoToday(p.at)}` : 'never recorded'}`), { note: 'Only the RS Manager button counts. It is not a measure of work.' });
}

// ── 70. What slowed people down ─────────────────────────────────────────────
async function monthlyAskJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  if (Number(today.slice(8)) > 7) return [];
  const month = today.slice(0, 7);
  return (await team()).filter((p) => p.phoneKey).map((p) => textItem(`${month}:${p.phoneKey}`, p,
    `Hi ${first(p.name)}, monthly question: what slowed you down this past month? Tell the office in a sentence or two (replies to this text are not read).`, 'monthly_ask', month));
}

async function slowdownsReport(input, ctx) {
  const month = todayOf(ctx).slice(0, 7);
  const rows = (await kept('h-people_slow')).map((r) => r.data).filter((d) => d.day >= addDays(`${month}-01`, -31));
  const heard = new Set(rows.filter((d) => d.day.startsWith(month)).map((d) => fold(d.who)));
  const quiet = (await team()).filter((p) => !heard.has(fold(p.name))).map((p) => p.name);
  return answer(rows.length ? `${plural(rows.length, 'answer')} about what slowed people down.` : 'No answers have been noted.',
    rows.map((d) => `${d.who} (${d.day}): ${d.note}`), { notHeardThisMonth: quiet.slice(0, 12) }, 15);
}

async function planSlowdown(input, ctx) {
  const who = await oneStaff(input.who);
  const note = text(input.note, 400);
  if (!note) throw new Plain('What did they say?');
  const day = todayOf(ctx);
  return {
    verb: `note that ${who.name} said this slowed them down: "${note}"`,
    run: async () => {
      await keep('h-people_slow', `${who.email || fold(who.name)}:${day}`, { who: who.name, day, note }, BY);
      return { line: `noted what ${who.name} said`, detail: { who: who.name } };
    }
  };
}

// ── 71. The morning marketing report, read from its own Drive folder ────────
// No new sign-in and no new way in: the site reads a folder he shares with the
// Google account it already uses. Off until MARKETING_REPORT_FOLDER_ID is set.
const reportFolder = () => text(process.env.MARKETING_REPORT_FOLDER_ID);

async function driveReader() {
  const raw = process.env.GOOGLE_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  const { google } = await import('googleapis');
  const auth = new google.auth.GoogleAuth({ credentials: JSON.parse(raw.trim()), scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
  return google.drive({ version: 'v3', auth });
}

export async function findMarketingReport({ drive = null, now = new Date() } = {}) {
  const folder = reportFolder();
  if (!/^[\w-]{5,}$/.test(folder)) return { error: 'The report folder is not set up: share it with the site\'s Google account and set MARKETING_REPORT_FOLDER_ID.' };
  const d = drive || await driveReader();
  if (!d) return { error: 'The site has no Google account set up to read Drive.' };
  const { data } = await d.files.list({ q: `'${folder}' in parents and trashed = false`, orderBy: 'modifiedTime desc', pageSize: 10, fields: 'files(id,name,mimeType,modifiedTime)', supportsAllDrives: true, includeItemsFromAllDrives: true });
  const file = (data?.files || []).find((f) => f.mimeType === 'application/vnd.google-apps.document' || /^text\//.test(f.mimeType));
  if (!file) return { error: 'There is no report document in that folder.' };
  const age = (now.getTime() - Date.parse(file.modifiedTime)) / 3600_000;
  if (!(age <= REPORT_FRESH_HOURS)) return { error: `The newest report there, ${file.name}, is from ${String(file.modifiedTime).slice(0, 10)}, too old to pass off as today's.`, stale: true };
  return { file, drive: d };
}

async function saveReport({ file, drive }) {
  const stamp = `${file.id}:${file.modifiedTime}`;
  if ((await kept('h-people_report')).some((r) => r.ref === stamp)) return { ok: true, already: true, name: file.name };
  const res = file.mimeType === 'application/vnd.google-apps.document'
    ? await drive.files.export({ fileId: file.id, mimeType: 'text/plain' }, { responseType: 'text' })
    : await drive.files.get({ fileId: file.id, alt: 'media', supportsAllDrives: true }, { responseType: 'text' });
  const { saveMarketingSnapshot } = await import('./manager-marketing');
  const saved = await saveMarketingSnapshot({ text: String(res?.data || ''), covers: `${file.name}, ${String(file.modifiedTime).slice(0, 10)}`, by: 'Drive report' });
  if (saved.error) return saved;
  await keep('h-people_report', stamp, { name: file.name }, BY);
  return { ok: true, name: file.name, chars: saved.chars };
}

async function planReadReport(input, ctx) {
  const found = await findMarketingReport({ drive: ctx.drive, now: nowOf(ctx) });
  if (found.error) throw new Plain(found.error);
  return {
    verb: `read the marketing report "${found.file.name}" from its Drive folder`,
    run: async () => {
      const r = await saveReport(found);
      if (r.error) throw new Plain(r.error);
      return { line: r.already ? `I already have ${r.name}` : `read ${r.name}`, detail: { name: r.name } };
    }
  };
}

async function reportJob({ now = new Date(), drive = null, dry = false } = {}) {
  if (!reportFolder()) return [];
  const today = torontoToday(now);
  const complain = (why) => [item(today, SERVICE_EMAIL, 'I could not read the marketing report', [why])];
  try {
    const found = await findMarketingReport({ drive, now });
    // A report that is only late is waited for until late morning.
    if (found.error) return found.stale && torontoHour(now) < 11 ? [] : complain(found.error);
    if (!dry) { const r = await saveReport(found); if (r.error) return complain(r.error); }
    return [];
  } catch (e) { return complain(`Drive did not answer: ${e?.message || 'unknown error'}.`); }
}

// ── 72. What to post today, cheapest first ──────────────────────────────────
async function ourUnits() {
  const { getAvailable } = await import('./inventory');
  const { decorate } = await import('./pricing');
  return (await decorate((await getAvailable()).filter((u) => !u.comingSoon && !u.marketplace && !u.vesta)))
    .filter((u) => Number(u.price) > 0);
}
const nameOf = (u) => [u.make, u.model].filter(Boolean).join(' ') || u.title || u.id;
const unitLine = (u) => `${u.id}: ${nameOf(u)}, ${money(u.price)} plus tax`;

export async function postPicks({ limit = 8 } = {}) {
  const { hasRealImage } = await import('./images');
  const [t] = await all(`SELECT to_regclass('manager_hc_fb_posts')::text AS t`);
  const up = new Set(t.t ? (await all('SELECT sku FROM manager_hc_fb_posts WHERE taken_down_at IS NULL')).map((r) => r.sku) : []);
  const units = (await ourUnits()).sort((a, b) => a.price - b.price);
  const seen = new Set(units.filter((u) => up.has(u.id)).map((u) => fold(nameOf(u))));
  const picks = []; let noPhoto = 0;
  for (const u of units) {
    if (up.has(u.id) || seen.has(fold(nameOf(u)))) continue;
    if (!hasRealImage(u)) { noPhoto += 1; continue; }
    seen.add(fold(nameOf(u)));
    if (picks.length < limit) picks.push(u);
  }
  return { picks, noPhoto, up: up.size };
}

async function postToday() {
  const p = await postPicks();
  return answer(p.picks.length ? `${plural(p.picks.length, 'unit')} to post today, cheapest first.` : 'Nothing new to post: what has a photo is already noted as posted.',
    p.picks.map(unitLine), {
      ...(p.noPhoto ? { noPhoto: `${plural(p.noPhoto, 'unit')} left out for want of a photo.` } : {}),
      note: `${p.up ? 'Units noted as posted are left out.' : 'No posts have been noted, so I cannot leave any out as already posted.'} You post them yourself; tell me and I will note it.`
    });
}

async function postJob({ now = new Date() } = {}) {
  const p = await postPicks();
  if (!p.picks.length) return [];
  return [item(torontoToday(now), SERVICE_EMAIL, `${plural(p.picks.length, 'unit')} to post today`, [...p.picks.map(unitLine), `${SITE_URL}/admin/fb-listings has the captions and photos.`])];
}

// ── 78. No photo, before an email goes out ──────────────────────────────────
async function emailPhotos(input) {
  const { emailImage } = await import('./campaign-design');
  const units = await ourUnits();
  const wanted = (Array.isArray(input.skus) ? input.skus : []).map((s) => text(s).toUpperCase()).filter(Boolean);
  const list = wanted.length ? units.filter((u) => wanted.includes(String(u.id).toUpperCase())) : units;
  const bad = list.filter((u) => !emailImage(u.image)).sort((a, b) => a.price - b.price);
  const gone = wanted.filter((s) => !units.some((u) => String(u.id).toUpperCase() === s));
  return answer(bad.length ? `${plural(bad.length, 'unit')} would have no picture in an email.` : `All ${list.length} ${wanted.length ? 'named units' : 'units on sale'} have a picture that shows in an email.`,
    bad.map(unitLine), { ...(gone.length ? { notOnSale: gone.slice(0, 10) } : {}), note: 'The designed emails leave these out by themselves. Fix the picture under Photos before naming one by hand.' });
}

// ── 76, 77. Creators and Instagram follow-ups ───────────────────────────────
const contacts = async () => (await kept('h-people_creator')).map((r) => ({ ref: r.ref, ...r.data }));

export async function followUpsDue({ today = torontoToday() } = {}) {
  return (await contacts()).filter((c) => c.platform === 'instagram' && c.status === 'messaged' && daysBetween(c.on, today) >= FOLLOW_UP_DAYS)
    .sort((a, b) => a.on.localeCompare(b.on));
}

async function creators(input, ctx) {
  const list = (await contacts()).sort((a, b) => b.on.localeCompare(a.on));
  const n = (s) => list.filter((c) => c.status === s).length;
  return answer(list.length ? `${plural(list.length, 'contact')} on the list: ${n('replied')} replied, ${n('agreed')} agreed, ${n('messaged')} waiting.` : 'No creators or contacts are logged.',
    list.map((c) => `${c.name} (${c.platform}): ${c.status} ${c.on}${c.rate && ctx.caller === 'Owner' ? `, rate ${c.rate}` : ''}${c.note ? `, ${c.note}` : ''}`), {}, 15);
}

async function igDue(input, ctx) {
  const today = todayOf(ctx);
  const due = await followUpsDue({ today });
  return answer(due.length ? `${plural(due.length, 'Instagram follow-up')} due.` : 'No Instagram follow-up is due.',
    due.map((c) => `${c.name}: messaged ${c.on}, ${daysBetween(c.on, today)} days ago`), { note: 'I cannot read Instagram. Tell me when somebody replies.' });
}

async function planContact(input, ctx) {
  const name = text(input.who, 80);
  if (name.length < 2) throw new Plain('Who is it?');
  const status = CONTACT_STATUS.includes(input.status) ? input.status : null;
  if (!status) throw new Plain('Messaged, replied, agreed or declined?');
  const hits = (await contacts()).filter((c) => fold(c.name) === fold(name));
  const platform = text(input.platform, 30).toLowerCase() || (hits.length === 1 ? hits[0].platform : 'instagram');
  const was = hits.find((c) => c.platform === platform);
  const data = {
    name: was?.name || name, platform, status, on: todayOf(ctx),
    rate: text(input.rate, 80) || was?.rate || null, note: text(input.note, 200) || was?.note || null
  };
  return {
    verb: `log ${data.name} on ${platform} as ${status}${text(input.rate) ? `, rate ${data.rate}` : ''}. Nothing is sent to them`,
    run: async () => {
      await keep('h-people_creator', `${platform}:${fold(data.name)}`, data, BY);
      return { line: `logged ${data.name} as ${status}`, detail: { name: data.name, platform } };
    }
  };
}

async function followUpJob({ now = new Date() } = {}) {
  const today = torontoToday(now);
  const due = await followUpsDue({ today });
  if (!due.length) return [];
  return [item(today, SERVICE_EMAIL, `${plural(due.length, 'Instagram follow-up')} due`, due.slice(0, 20).map((c) => `${c.name}: messaged ${c.on}, no reply noted`))];
}

// ── 79. Which posts brought messages ────────────────────────────────────────
async function postMessages(input, ctx) {
  const today = todayOf(ctx);
  const from = addDays(today, -29);
  const by = new Map();
  for (const r of await kept('h-people_msg')) {
    if (r.data.day >= from) by.set(r.data.post, (by.get(r.data.post) || 0) + 1);
  }
  const rows = [...by].sort((a, b) => b[1] - a[1]).map(([p, n]) => `${p}: ${plural(n, 'message')} noted`);
  const leads = await all(`SELECT utm_campaign AS c, count(*)::int AS n FROM leads WHERE COALESCE(utm_campaign,'') <> '' AND (created_at AT TIME ZONE 'America/Toronto')::date >= $1::date GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, [from]);
  return answer(rows.length || leads.length ? 'Messages and leads by post or campaign, last 30 days.' : 'Nothing ties a message to a post in the last 30 days.',
    [...rows, ...leads.map((l) => `Campaign ${l.c}: ${plural(l.n, 'lead')} from its link`)],
    { note: 'I cannot read Facebook or Instagram messages. A post counts only when somebody tells me, or its link carried a campaign name.' });
}

async function planPostMessage(input, ctx) {
  let post = text(input.post, 120);
  if (!post) throw new Plain('Which post was it? Give me the post number, the SKU or what it showed.');
  if (/^\d{1,6}$/.test(post)) {
    const { ensurePostSchema } = await import('./manager-marketing');
    await ensurePostSchema();
    const [p] = await all('SELECT id, title FROM marketing_posts WHERE id = $1', [Number(post)]);
    if (!p) throw new Plain(`There is no post number ${post}.`);
    post = `Post ${p.id}, ${p.title}`;
  } else post = post.toUpperCase();
  const day = todayOf(ctx);
  return {
    verb: `note one buyer message from "${post}"`,
    run: async () => {
      // Its own ref each time: every message is one more.
      await keep('h-people_msg', `${day}:${nowOf(ctx).getTime()}:${Math.random().toString(36).slice(2, 7)}`, { post, day }, BY);
      return { line: `noted a message from ${post}`, detail: { post } };
    }
  };
}

// ── 80. Next month's offers, from what is not selling ───────────────────────
async function offerPlan(input, ctx) {
  const units = await ourUnits();
  const sold = new Map((await all(
    `SELECT p.category, count(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.sku = oi.sku
      WHERE ${SALE('o')} AND o.created_at > $1::timestamptz - interval '30 days' GROUP BY 1`, [nowOf(ctx).toISOString()])).map((r) => [fold(r.category), r.n]));
  let received = null;
  try {
    const sheets = ctx.trackerRows ? null : await import('./sheets');
    const rows = ctx.trackerRows ? await ctx.trackerRows() : sheets.sheetsConfigured() ? await sheets.readTrackerRows() : null;
    if (rows) received = new Map(rows.map((r) => [fold(r.sku), r.dateReceived]));
  } catch (e) { console.error('offer plan: tracker not read', e?.message || e); }
  const { ageDays } = await import('./manager-policy');
  const groups = new Map();
  for (const u of units) {
    const g = groups.get(u.category) || { category: u.category, units: [], sold: sold.get(fold(u.category)) || 0 };
    g.units.push({ ...u, age: received ? ageDays(received.get(fold(u.id)), nowOf(ctx).getTime()) : null });
    groups.set(u.category, g);
  }
  // Most stock for each one sold first.
  const list = [...groups.values()].sort((a, b) => b.units.length / (b.sold + 1) - a.units.length / (a.sold + 1));
  const rows = list.slice(0, 4).map((g) => {
    const old = g.units.filter((u) => u.age >= 60);
    const lead = (old.length ? old : g.units).slice().sort((a, b) => (b.age || 0) - (a.age || 0) || a.price - b.price).slice(0, 3);
    return `${g.category}: ${g.units.length} on sale, ${g.sold} sold in 30 days${received ? `, ${old.length} over 60 days old` : ''}. Feature ${lead.map((u) => `${u.id} at ${money(u.price)}`).join(', ')}`;
  });
  const [y, m] = todayOf(ctx).split('-').map(Number);
  const next = new Date(Date.UTC(y, m, 1)).toLocaleDateString('en-CA', { month: 'long', timeZone: 'UTC' });
  return answer(rows.length ? `For ${next}, build the offers around ${list[0].category}.` : 'There is no stock on sale to plan around.',
    rows, { ...(received ? {} : { missing: 'I could not read the tracker, so how long each unit has sat is missing.' }), note: 'A starting list, not prices. For a price cut ask for stale stock; nothing is changed or sent.' });
}

// ── Doors ───────────────────────────────────────────────────────────────────
export const PLANS = {
  'h-people_ask_phone': askPhoneJob, 'h-people_sales_cover': salesCoverJob, 'h-people_praise': praiseJob,
  'h-people_monthly_ask': monthlyAskJob, 'h-people_post_today': postJob, 'h-people_followups': followUpJob,
  'h-people_marketing_report': reportJob
};

// The two staff texts go on the staff record (manager-auto's after()).
const logSent = (i) => query(
  `INSERT INTO staff_texts (kind, nudge, subject, sent_by, to_name, to_email, to_phone, body, status)
   VALUES ('plan',$1,$2,'Manager (AI)',$3,$4,$5,$6,'sent')`,
  [i.nudge, i.subject, i.staff.name, i.staff.email || null, i.staff.phoneKey, String(i.body).slice(0, 1500)]);
export const AFTER = { 'h-people_praise': logSent, 'h-people_monthly_ask': logSent };

const READ = {
  no_phone: noPhoneReport, sales_cover: salesCoverReport, time_off: timeOffReport, good_days: goodDaysReport, not_using_me: notUsing,
  slowdowns: slowdownsReport, post_today: postToday, email_photos: emailPhotos, creators, instagram_followups: igDue,
  post_messages: postMessages, offer_plan: offerPlan
};
const PLAN = {
  save_phone: planSavePhone, send_checklist: planChecklist, add_time_off: planAddOff, remove_time_off: planRemoveOff, praise: planPraise,
  note_slowdown: planSlowdown, log_contact: planContact, note_post_message: planPostMessage, read_marketing_report: planReadReport
};

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('people tools failed', e?.message || e);
  return { error: `I could not do that (${e?.message || 'unknown error'}).` };
};

async function ready() {
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  await ensureStore();
}

async function planAction(input, ctx) {
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  await ready();
  return plan(input, ctx);
}

export async function precheck(name, input = {}, ctx = {}) {
  if (!GATED.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}

export async function readBack(name, input = {}, ctx = {}) {
  if (!GATED.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}

export async function run(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'people_look') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      await ready();
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'people_do') {
      const plan = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      const r = await plan.run(ctx);
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}

const look = (report, note) => ({ how: 'report', use: report, note });
const act = (action, note) => ({ how: 'action', use: action, note });
const job = (id, note) => ({ how: 'job', use: id, note });
const existing = (use, note) => ({ how: 'existing', use, note });

export const IDEAS = {
  61: job('h-people_ask_phone', 'Emails anyone who clocked in that day with no number; report no_phone and action save_phone go with it.'),
  62: existing('clock_reminder job; crew_action remind_clocked_in', 'Texts anyone on the clock nine hours or more; it goes by hours worked, not closing time.'),
  63: act('send_checklist', 'Texts a new hire their role\'s first five days; people_cover_act start_training still tracks them.'),
  64: existing('crew_help how_to', 'Answers only from what is written in the playbooks.'),
  65: existing('ops_insight tech_match', 'Ranks who fixes what from service visits; workshop repairs are counts only.'),
  66: job('h-people_sales_cover', 'Warns when open with no sales person clocked in; there is no rota, so never ahead of time.'),
  67: act('add_time_off', 'Records requests and shows overlaps in the same group and booked stops; report time_off.'),
  68: job('h-people_praise', 'Texts a driver with a clean day or a rep with their best day in four weeks; action praise does it by hand.'),
  69: look('not_using_me', 'Lists staff with no message to the team assistant in seven days.'),
  70: job('h-people_monthly_ask', 'Texts the question monthly; answers reach me only when the office notes them (note_slowdown).'),
  71: job('h-people_marketing_report', 'Reads the report from a Drive folder he shares with the site\'s existing Google account (MARKETING_REPORT_FOLDER_ID); no sign-in changes.'),
  72: look('post_today', 'Cheapest units with a photo that are not noted as posted.'),
  73: existing('selling_desk fb_takedown; hc_fb_takedown job', 'Lists what to take down; Meta forbids removing Marketplace listings by script.'),
  74: existing('team_insight ad_sales', 'Ads and campaigns to paid sales; which of our own pages a buyer landed on is not recorded.'),
  75: existing('money_ad_waste job', 'Reports spend with no lead or sale in a week and recommends; nothing in the app can pause an ad.'),
  76: act('log_contact', 'One list of creators, replies and quoted rates; report creators.'),
  77: job('h-people_followups', 'Reminds the office after three days on Instagram contacts that were logged; Instagram cannot be read.'),
  78: look('email_photos', 'Lists units whose picture would not show in an email.'),
  79: look('post_messages', 'Counts messages that were noted (note_post_message) and leads with a campaign link; inboxes cannot be read.'),
  80: look('offer_plan', 'Stock against 30-day sales by category, with units to feature; suggests no discount figure.')
};
