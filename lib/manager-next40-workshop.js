// The Manager and the Appliance Repair Workshop (an RS Solutions course): answering
// sign-up questions, unpaid seats, joining details, attendance and certificates,
// graduates, and what a class made.
//
// TWO tools. `workshop` only reads. `workshop_do` writes, each after a yes.
//
// WHERE THE DATA IS. rssolutions.ca keeps its applicants and payments in its own
// store, which this app cannot read. So students, payments, costs and attendance
// here are ONLY what the owner or office records through this file, and every
// answer built on them says so.
//
// Rules that must hold:
//   · Course facts are the documented ones (rs-solutions src/lib/workshop.ts and
//     workshopTerms.ts, terms 2026-12-03) or what the owner records. Nothing else.
//     lib/workshop.js in THIS repo is an old page with old dates and price: never read it.
//   · Nothing is sent without the owner's yes to THAT message.
//   · One reminder per person per 5 days.
//   · A certificate only for recorded attendance, and no accreditation is claimed.
//   · Seat counts are not put in anything a customer sees (owner).
//
// Do NOT import manager-auto* or manager-tools.js from here: they merge these in.
import { createHash } from 'node:crypto';
import { query, hasDb } from './db';
import { consentStatus } from './consent';
import { unsubscribeUrl } from './campaigns';
import { torontoToday, money, round2, dispatchDesk, SERVICE_EMAIL, BUSINESS_ADDRESS, HST_RATE } from './constants';

const REPORTS = ['facts', 'reply', 'roster', 'unpaid', 'message', 'certificates', 'graduates', 'money'];
const ACTIONS = ['class_set', 'student_add', 'student_cancel', 'payment', 'cost', 'attendance', 'reply_send', 'remind_send', 'certificate_send', 'followup_send', 'hiring_answer'];
const KINDS = ['chase', 'joining', 'reminder'];
const COSTS = ['instructor', 'kits_and_books', 'advertising', 'card_fees', 'other'];
const GAP_DAYS = 5;

// Documented courses. A row the owner records with the same id wins, field by field.
const DOC_PRICE = 1999; // before HST
const doc = (id, days) => ({
  id, days, start: days[0], end: days[days.length - 1], price: DOC_PRICE, hours: '10am to 4pm', place: BUSINESS_ADDRESS, documented: true
});
const DOCUMENTED = [
  doc('nov-2026', ['2026-11-21', '2026-11-22', '2026-11-28', '2026-11-29', '2026-12-05', '2026-12-06', '2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20', '2026-12-27']),
  doc('jan-2027', ['2027-01-16', '2027-01-17', '2027-01-23', '2027-01-24', '2027-01-30', '2027-01-31', '2027-02-06', '2027-02-07', '2027-02-13', '2027-02-14', '2027-02-20'])
];
const REFUNDS = {
  'nov-2026': 'Full refund if cancelled by November 7, 2026; 50% of tuition from November 8 to 13; none from November 14.',
  'jan-2027': 'Full refund if cancelled by January 2, 2027; 50% of tuition from January 3 to 8; none from January 9.'
};
const COVERS = 'basic electricity and safety, microwaves, stoves, dryers, dishwashers, washers, and an introduction to gas appliances and refrigeration';
const INCLUDES = 'a textbook, a workbook, a multimeter, a tool kit, and a certificate of completion for students who complete the workshop';
const PAGE = 'https://rssolutions.ca/workshop';
const NOT_HERE = 'From what is recorded with me only. The website keeps its own applicants and payments, which I cannot read.';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description = '') => ({ type: 'string', description });
const numb = (description = '') => ({ type: 'number', description });
const bool = (description = '') => ({ type: 'boolean', description });
const SHARED = {
  class: str('Course, e.g. january. Default: the next one.'), who: str('Student name or email.'), id: numb('Student number.'),
  kind: { type: 'string', enum: [...KINDS, 'hiring', 'review'] }, link: str('Review link he gave.')
};

export const TOOLS_HW = [
  {
    name: 'workshop',
    description: 'Read only, repair workshop: course facts, draft reply to a sign-up question, students, unpaid seats, draft reminder or follow-up, certificates due, graduates, what a class made.',
    input_schema: S({ report: { type: 'string', enum: REPORTS }, ...SHARED }, ['report'])
  },
  {
    name: 'workshop_do',
    description: 'Repair workshop, after a yes: record course details, student, payment, cost or attendance; send a reply, payment reminder, joining details, certificate or graduate follow-up.',
    input_schema: S({
      action: { type: 'string', enum: ACTIONS }, ...SHARED,
      all: bool('remind_send joining or reminder: everyone paid.'),
      name: str(), email: str(), phone: str(), total: numb('Agreed total with HST, only if different.'),
      amount: numb(), method: str(), date: str('YYYY-MM-DD.'), refund: bool(),
      cost_kind: { type: 'string', enum: COSTS }, note: str(),
      names: { type: 'array', items: { type: 'string' } }, present: bool('attendance. Default true.'),
      missed_ok: bool('certificate: he says issue despite missed days.'),
      subject: str('Only if he dictated it.'), message: str('Only if he dictated the words.'),
      answer: { type: 'string', enum: ['yes', 'no', 'later'] },
      id_new: str('class_set: short code.'), days: { type: 'array', items: { type: 'string' }, description: 'class_set: class dates.' },
      price: numb('class_set: before HST.'), hours: str(), place: str(), join_note: str(), pay_how: str(), review_link: str()
    }, ['action'])
  }
];
export const NAMES_HW = new Set(TOOLS_HW.map((t) => t.name));
export const GATED_HW = new Set(['workshop_do']);

export const JOBS_HW = {
  hw_unpaid: { label: 'Workshop seats not fully paid', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1 },
  hw_class_soon: { label: 'Workshop class coming: who has not had details', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1 },
  hw_certificates: { label: 'Workshop certificates waiting to go', audience: 'office', defaultOn: false, hours: [9, 12], cap: 1 }
};

// ── Schema and small helpers ────────────────────────────────────────────────
export async function ensureWorkshopSchema() {
  await query(`
    CREATE TABLE IF NOT EXISTS manager_hw_classes (
      id text PRIMARY KEY, start_date date, end_date date, days jsonb, price numeric(10,2), hours text, place text,
      join_note text, pay_how text, review_link text, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_hw_students (
      id serial PRIMARY KEY, class_id text NOT NULL, name text NOT NULL, email text, phone text,
      cancelled boolean NOT NULL DEFAULT false, agreed_total numeric(10,2), cert_no text, cert_at timestamptz,
      hiring_answer text, hiring_note text, added_by text, added_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_hw_payments (
      id serial PRIMARY KEY, student_id int NOT NULL, amount numeric(10,2) NOT NULL, method text, paid_on date NOT NULL,
      ref text, added_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_hw_costs (
      id serial PRIMARY KEY, class_id text NOT NULL, kind text NOT NULL, amount numeric(10,2) NOT NULL, note text,
      spent_on date NOT NULL, added_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_hw_attendance (
      student_id int NOT NULL, day date NOT NULL, present boolean NOT NULL, recorded_by text,
      recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (student_id, day));
    CREATE TABLE IF NOT EXISTS manager_auto_sends (
      job text NOT NULL, ref text NOT NULL, at timestamptz NOT NULL DEFAULT now(), status text NOT NULL DEFAULT 'claimed',
      sent_to text, body text, reason text, PRIMARY KEY (job, ref))`);
}

class Plain extends Error {}
const text = (v) => String(v ?? '').trim();
const words = (s) => text(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const hasWords = (name, said) => { const have = words(name).join(' '); const w = words(said); return w.length > 0 && w.every((x) => have.includes(x)); };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const digest = (s) => createHash('sha1').update(String(s)).digest('base64url').slice(0, 12);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(text(d)) && !Number.isNaN(Date.parse(`${text(d)}T12:00:00Z`))
  && new Date(`${text(d)}T12:00:00Z`).toISOString().slice(0, 10) === text(d);
const nowOf = (ctx) => ctx.now || new Date();
const todayOf = (ctx) => torontoToday(nowOf(ctx));
const ownerOnly = (ctx, what) => { if (ctx.caller !== 'Owner') throw new Plain(`Only the owner, on his own line, can ${what}.`); };
const realEmail = (e) => /^[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+$/.test(text(e));
const first = (name) => text(name).split(/\s+/)[0] || 'there';
const missingTable = (e) => /relation "[^"]+" does not exist/i.test(e?.message || '');
const rowsOr = async (sql, params) => query(sql, params).then((r) => r.rows).catch((e) => { if (missingTable(e)) return []; throw e; });
const dayName = (d) => new Intl.DateTimeFormat('en-CA', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
const withTax = (price) => round2(price * (1 + HST_RATE));

// His own words may not claim what the course does not have.
function cleanCopy(s) {
  if (/one[\s-]+of[\s-]+a[\s-]+kind/i.test(s)) throw new Plain('We do not say "one of a kind" in anything a customer sees. Reword it.');
  if (/accredit|government[\s-]+approved|licen[cs]ed (technician|certificate)|guaranteed? (a )?job/i.test(s)) {
    throw new Plain('I will not claim accreditation, a licence or a job. Reword it.');
  }
  return s;
}

// ── Courses ─────────────────────────────────────────────────────────────────
async function classes() {
  const rows = await rowsOr(
    `SELECT id, days, price::float AS price, hours, place, join_note, pay_how, review_link FROM manager_hw_classes`);
  const all = new Map(DOCUMENTED.map((c) => [c.id, { ...c }]));
  for (const r of rows) {
    const c = all.get(r.id) || { id: r.id, days: [], price: null, hours: null, place: null };
    if (r.days?.length) Object.assign(c, { days: r.days, start: r.days[0], end: r.days[r.days.length - 1] });
    for (const k of ['price', 'hours', 'place', 'join_note', 'pay_how', 'review_link']) if (r[k] != null) c[k] = r[k];
    all.set(r.id, c);
  }
  return [...all.values()].filter((c) => c.start).sort((a, b) => a.start.localeCompare(b.start));
}
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const label = (c) => `${MONTHS[Number(c.start.slice(5, 7)) - 1].replace(/^./, (x) => x.toUpperCase())} ${c.start.slice(0, 4)} course`;

async function classFor(said, ctx) {
  const all = await classes();
  const q = text(said).toLowerCase();
  if (!q) {
    const today = todayOf(ctx);
    const next = all.find((c) => c.start > today) || all.filter((c) => c.end >= today)[0];
    if (!next) throw new Plain('I have no upcoming course on record. Tell me its dates and price.');
    return next;
  }
  const month = MONTHS.findIndex((m) => q.split(/[^a-z0-9]+/).some((w) => w.length >= 3 && m.startsWith(w)));
  const year = q.match(/20\d\d/)?.[0];
  let hits = all.filter((c) => c.id.toLowerCase() === q);
  if (!hits.length && month >= 0) hits = all.filter((c) => Number(c.start.slice(5, 7)) === month + 1 && (!year || c.start.startsWith(year)));
  if (hits.length !== 1) throw new Plain(`Which course? ${all.map(label).join(', ')}.`);
  return hits[0];
}

// ── Students ────────────────────────────────────────────────────────────────
async function students(where = 'true', params = []) {
  const rows = await rowsOr(
    `SELECT s.id, s.class_id, s.name, lower(s.email) AS email, s.phone, s.cancelled, s.agreed_total::float AS agreed_total,
            s.cert_no, s.cert_at, s.hiring_answer
       FROM manager_hw_students s WHERE ${where} ORDER BY s.name, s.id`, params);
  if (!rows.length) return [];
  const paid = new Map((await rowsOr(
    `SELECT student_id, sum(amount)::float AS paid, max(paid_on)::text AS last FROM manager_hw_payments GROUP BY student_id`)).map((r) => [r.student_id, r]));
  const att = new Map();
  for (const a of await rowsOr('SELECT student_id, day::text AS day, present FROM manager_hw_attendance')) {
    if (!att.has(a.student_id)) att.set(a.student_id, new Map());
    att.get(a.student_id).set(a.day, a.present);
  }
  return rows.map((s) => ({ ...s, paid: round2(paid.get(s.id)?.paid || 0), lastPaid: paid.get(s.id)?.last || null, att: att.get(s.id) || new Map() }));
}
const totalOf = (s, c) => s.agreed_total ?? (c?.price != null ? withTax(c.price) : null);
const owing = (s, c) => (totalOf(s, c) == null ? null : round2(Math.max(0, totalOf(s, c) - s.paid)));
const attended = (s, c) => c.days.filter((d) => s.att.get(d) === true).length;

async function findStudent(input, classId = null) {
  if (Number(input.id)) {
    const [s] = await students('s.id = $1', [Number(input.id)]);
    if (!s) throw new Plain('I have no student with that number.');
    return s;
  }
  const who = text(input.who);
  if (!who) throw new Plain('Which student?');
  let hits = (await students('NOT s.cancelled')).filter((s) => (who.includes('@') ? s.email === who.toLowerCase() : hasWords(s.name, who)));
  if (classId && hits.some((s) => s.class_id === classId)) hits = hits.filter((s) => s.class_id === classId);
  if (!hits.length) throw new Plain(`${who} is not on my workshop list. Add them first.`);
  if (hits.length > 1) throw new Plain(`More than one matches ${who}: ${hits.slice(0, 5).map((s) => `${s.id} ${s.name} ${s.class_id}`).join('; ')}. Which number?`);
  return hits[0];
}
const classOf = async (s) => {
  const c = (await classes()).find((x) => x.id === s.class_id);
  if (!c) throw new Plain(`I have no details for the course ${s.class_id}.`);
  return c;
};

// ── Sending ─────────────────────────────────────────────────────────────────
async function status(email) {
  try { return (await consentStatus([email], 'email')).get(email.toLowerCase()); }
  catch { throw new Plain('I could not read the consent list, so I will not send anything.'); }
}
async function lastReminder(email) {
  const [r] = await rowsOr(
    `SELECT max(at) AS at FROM manager_auto_sends WHERE job IN ('hw_remind','hw_grad') AND lower(sent_to) = $1`, [email]);
  return r?.at ? new Date(r.at) : null;
}
const tooSoon = async (email, ctx) => {
  const at = await lastReminder(email);
  return at && nowOf(ctx) - at < GAP_DAYS * 86400_000 ? torontoToday(at) : null;
};

function mailHtml(body, email, why, inner = '') {
  const url = why ? unsubscribeUrl(email) : null;
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#222">${esc(body).replace(/\n/g, '<br/>')}${inner}
<hr style="border:none;border-top:1px solid #eee;margin:22px 0"/>
<p style="font-size:12px;color:#777">RS Solutions, ${esc(BUSINESS_ADDRESS)}, <a href="mailto:${esc(dispatchDesk())}">${esc(dispatchDesk())}</a>${why ? `<br/>You are receiving this because ${esc(why)}. <a href="${esc(url)}">Unsubscribe</a>` : ''}</p></div>`;
}

// Claimed first, so a second yes cannot send the same thing twice.
async function sendOnce(job, ref, m, at) {
  const claim = await query(
    'INSERT INTO manager_auto_sends (job, ref, at, sent_to, body) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (job, ref) DO NOTHING RETURNING ref',
    [job, ref, at.toISOString(), m.to, m.body.slice(0, 2000)]);
  if (!claim.rows.length) return { ok: false, error: 'it was already sent' };
  let r;
  try {
    const { sendEmail } = await import('./email');
    r = await sendEmail({
      to: m.to, subject: m.subject, html: m.html, brand: 'rs_solutions',
      ...(m.unsubscribe ? { headers: { 'List-Unsubscribe': `<${unsubscribeUrl(m.to)}>, <mailto:${dispatchDesk()}?subject=unsubscribe>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {})
    });
  } catch (e) { r = { ok: false, error: e?.message }; }
  if (r?.ok) await query(`UPDATE manager_auto_sends SET status = 'sent' WHERE job = $1 AND ref = $2`, [job, ref]);
  else await query('DELETE FROM manager_auto_sends WHERE job = $1 AND ref = $2', [job, ref]);
  return r || { ok: false };
}
const didNotGo = (r) => new Plain(`The message did NOT go (${r.reason || r.error || 'send failed'}).`);

// ── 1. Sign-up questions ────────────────────────────────────────────────────
function factRows(c) {
  return [
    `Dates: ${dayName(c.start)} to ${dayName(c.end)}, ${plural(c.days.length, 'day')}${c.hours ? `, ${c.hours}` : ''}`,
    c.price != null ? `Price: ${money(c.price)} plus HST, ${money(withTax(c.price))} in all` : 'Price: not recorded',
    `Where: ${c.place || 'not recorded'}`,
    ...(c.documented ? [`Covers: ${COVERS}`, `Included: ${INCLUDES}`] : []),
    ...(REFUNDS[c.id] ? [`Refunds: ${REFUNDS[c.id]}`] : []),
    ...(c.documented ? ['A seat is held only once payment is received. Online, Interac e-transfer or cash. Bring government photo ID to the first class.'] : []),
    ...(c.pay_how ? [`How to pay: ${c.pay_how}`] : []),
    ...(c.join_note ? [`Joining note: ${c.join_note}`] : [])
  ];
}
async function facts(input, ctx) {
  const c = await classFor(input.class, ctx);
  return {
    headline: `${label(c)}: starts ${dayName(c.start)}, ${c.price != null ? `${money(c.price)} plus HST` : 'no price recorded'}.`,
    rows: factRows(c), note: 'Anything not listed here, I do not know. Do not guess; ask the owner.'
  };
}
function replyDraft(c, name) {
  return [
    `Hello ${name ? first(name) : 'there'},`, '',
    'Thank you for asking about the RS Solutions Appliance Repair Workshop.', '',
    ...factRows(c).filter((r) => !r.startsWith('Joining note')), '',
    ...(c.documented ? [`You can apply at ${PAGE}`] : []),
    'Reply to this email with any other question.', '', 'RS Solutions'
  ].join('\n');
}
async function reply(input, ctx) {
  const c = await classFor(input.class, ctx);
  if (c.start <= todayOf(ctx)) return { headline: `The ${label(c)} has already started. Name the next one, or tell me its dates.`, rows: [] };
  return { headline: `Draft reply about the ${label(c)}. Nothing is sent.`, rows: [], draft: replyDraft(c) };
}
async function planReply(input, ctx) {
  ownerOnly(ctx, 'send a reply about the workshop');
  const email = text(input.email || (text(input.who).includes('@') ? input.who : '')).toLowerCase();
  if (!realEmail(email)) throw new Plain('What email address did they write from?');
  const dictated = text(input.message).slice(0, 2000);
  const c = dictated ? null : await classFor(input.class, ctx);
  if (c && c.start <= todayOf(ctx)) throw new Plain(`The ${label(c)} has already started. Which course should the reply offer?`);
  const body = dictated ? cleanCopy(dictated) : replyDraft(c, input.name);
  const subject = cleanCopy(text(input.subject).slice(0, 150) || 'Your question about the Appliance Repair Workshop');
  return {
    verb: `email ${email}, subject "${subject}", saying: "${body}"`,
    run: async () => {
      const r = await sendOnce('hw_reply', `${digest(email)}:${digest(body)}`, { to: email, subject, body, html: mailHtml(body, email, null) }, nowOf(ctx));
      if (!r.ok) throw didNotGo(r);
      return { line: `replied to ${email}`, detail: {} };
    }
  };
}

// ── Students list, money owed ───────────────────────────────────────────────
async function roster(input, ctx) {
  const c = await classFor(input.class, ctx);
  const list = await students('s.class_id = $1 AND NOT s.cancelled', [c.id]);
  const owner = ctx.caller === 'Owner';
  const paid = list.filter((s) => s.paid > 0).length;
  return {
    headline: `${label(c)}: ${plural(list.length, 'person', 'people')} recorded, ${paid} with money in.`,
    rows: list.slice(0, 15).map((s) => `${s.id}: ${s.name}${owner ? `, paid ${money(s.paid)}${owing(s, c) ? `, owes ${money(owing(s, c))}` : ''}` : s.paid > 0 ? ', has paid' : ', nothing recorded paid'}`),
    note: NOT_HERE
  };
}
async function unpaidList(ctx, classSaid) {
  const all = await classes();
  const only = classSaid ? await classFor(classSaid, ctx) : null;
  const today = todayOf(ctx);
  return (await students('NOT s.cancelled'))
    .map((s) => ({ s, c: all.find((x) => x.id === s.class_id) }))
    .filter(({ s, c }) => c && (!only || c.id === only.id) && owing(s, c) > 0
      // Nothing paid on a course already under way is not an unpaid seat; it is a no-show applicant.
      && (s.paid > 0 || c.start > today));
}
async function unpaid(input, ctx) {
  ownerOnly(ctx, 'see who owes for the workshop');
  const list = await unpaidList(ctx, input.class);
  const sum = round2(list.reduce((n, x) => n + owing(x.s, x.c), 0));
  return {
    headline: list.length ? `${plural(list.length, 'seat')} not fully paid, ${money(sum)} outstanding.` : 'Nobody on my list owes for a seat.',
    rows: list.slice(0, 10).map(({ s, c }) => `${s.id}: ${s.name}, ${label(c)}, owes ${money(owing(s, c))}${s.email ? '' : ', no email'}`),
    note: NOT_HERE
  };
}

// ── 2 and 3. Payment reminder, joining details, class reminder ───────────────
function reminderFor(kind, s, c, ctx) {
  const today = todayOf(ctx);
  const hello = `Hello ${first(s.name)},`;
  const where = `${c.hours ? `, ${c.hours},` : ''} at ${c.place}`;
  if (kind !== 'chase' && !(s.paid > 0)) throw new Plain(`${s.name} has no payment recorded, so I will not send joining details.`);
  if (kind !== 'chase' && !c.place) throw new Plain(`Where is the ${label(c)}? Record the place first.`);
  if (kind === 'chase') {
    const due = owing(s, c);
    if (due == null) throw new Plain(`No price is recorded for the ${label(c)}.`);
    if (!due) throw new Plain(`${s.name} has paid in full.`);
    if (!(s.paid > 0) && c.start <= today) throw new Plain(`The ${label(c)} has started and ${s.name} paid nothing. Move them to the next course instead.`);
    const how = c.pay_how || 'Reply to this email and we will send you how to pay.';
    return {
      subject: s.paid > 0 ? 'Balance for your Appliance Repair Workshop seat' : 'Your Appliance Repair Workshop seat is not held yet',
      body: `${hello}\n\n${s.paid > 0 ? `We have ${money(s.paid)} from you for the ${label(c)}. The balance is ${money(due)}, HST included.` : `You are on our list for the ${label(c)}, starting ${dayName(c.start)}. A seat is held only once payment is received: ${money(due)}, HST included.`}\n\n${how}\n\nIf you have already paid, or no longer want the seat, just reply and tell us.\n\nRS Solutions`
    };
  }
  if (kind === 'joining') {
    if (c.end < today) throw new Plain(`The ${label(c)} is over.`);
    return {
      subject: `Joining details: Appliance Repair Workshop, ${dayName(c.start)}`,
      body: `${hello}\n\nHere are your joining details.\n\nFirst class: ${dayName(c.start)}${where}.\nAll class dates: ${c.days.map(dayName).join('; ')}.\n${c.documented ? 'Bring government-issued photo ID to the first class. The name must match your enrolment.\n' : ''}${c.join_note ? `${c.join_note}\n` : ''}\nReply with any question.\n\nRS Solutions`
    };
  }
  const next = c.days.find((d) => d >= today);
  if (!next) throw new Plain(`The ${label(c)} has no class day left.`);
  return {
    subject: `Reminder: workshop class ${dayName(next)}`,
    body: `${hello}\n\nA reminder that your next Appliance Repair Workshop class is ${dayName(next)}${where}.\n${c.documented && next === c.start ? 'Bring government-issued photo ID.\n' : ''}\nRS Solutions`
  };
}

async function messageReport(input, ctx) {
  const kind = text(input.kind);
  if (kind === 'hiring' || kind === 'review') {
    const s = await findStudent(input);
    const d = followupFor(kind, s, await classOf(s), input);
    return { headline: `Draft ${kind} follow-up for ${s.name}. Nothing is sent.`, rows: [`Subject: ${d.subject}`], draft: d.body };
  }
  if (!KINDS.includes(kind)) throw new Plain('A payment reminder, joining details, a class reminder, a hiring or a review follow-up?');
  if (kind === 'chase') ownerOnly(ctx, 'see a balance reminder');
  const s = await findStudent(input);
  const d = reminderFor(kind, s, await classOf(s), ctx);
  const soon = s.email ? await tooSoon(s.email, ctx) : null;
  return {
    headline: `Draft for ${s.name}. Nothing is sent.${!s.email ? ' They have no email on record.' : soon ? ` They had a reminder on ${soon}; wait ${GAP_DAYS} days.` : ''}`,
    rows: [`Subject: ${d.subject}`], draft: d.body
  };
}

async function oneReminder(kind, s, c, ctx) {
  if (s.cancelled) throw new Plain(`${s.name} is cancelled.`);
  if (!realEmail(s.email)) throw new Plain(`${s.name} has no email address.`);
  const d = reminderFor(kind, s, c, ctx);
  // Joining details and class reminders to a paying student are about what they bought.
  if (kind === 'chase' && (await status(s.email))?.basis === 'withdrawn') throw new Plain(`${s.name} unsubscribed. Phone them instead.`);
  const soon = await tooSoon(s.email, ctx);
  if (soon) throw new Plain(`${s.name} had a reminder on ${soon}. One every ${GAP_DAYS} days at most.`);
  return { s, ...d };
}

async function planRemind(input, ctx) {
  ownerOnly(ctx, 'send a workshop reminder');
  const kind = text(input.kind);
  if (!KINDS.includes(kind)) throw new Plain('A payment reminder, joining details, or a class reminder?');
  const list = [];
  let skipped = 0;
  if (input.all) {
    if (kind === 'chase') throw new Plain('Payment reminders go one person at a time.');
    const c = await classFor(input.class, ctx);
    for (const s of await students('s.class_id = $1 AND NOT s.cancelled', [c.id])) {
      try {
        const m = await oneReminder(kind, s, c, ctx);
        if (!list.some((x) => x.s.email === s.email)) list.push(m);
      } catch (e) { if (!(e instanceof Plain)) throw e; skipped += 1; }
    }
    if (!list.length) throw new Plain(`Nobody on the ${label(c)} can be sent that now: it takes a payment, an email and no reminder in ${GAP_DAYS} days.`);
  } else {
    const s = await findStudent(input, input.class ? (await classFor(input.class, ctx)).id : null);
    list.push(await oneReminder(kind, s, await classOf(s), ctx));
  }
  const verb = list.length === 1
    ? `email ${list[0].s.name} at ${list[0].s.email}, subject "${list[0].subject}", saying: "${list[0].body}"`
    : `email ${plural(list.length, 'student')} (${list.map((m) => m.s.name).join(', ')}) subject "${list[0].subject}", saying to the first: "${list[0].body}"${skipped ? `. ${skipped} left out` : ''}`;
  return {
    verb,
    run: async () => {
      let ok = 0; let last = null; const failed = [];
      for (const m of list) {
        const r = await sendOnce('hw_remind', `${m.s.id}:${kind}:${todayOf(ctx)}`, {
          to: m.s.email, subject: m.subject, body: m.body, unsubscribe: kind === 'chase',
          html: mailHtml(m.body, m.s.email, kind === 'chase' ? 'you applied for our workshop' : null)
        }, nowOf(ctx));
        if (r.ok) ok += 1; else { failed.push(m.s.name); last = r; }
      }
      if (!ok) throw didNotGo(last);
      return { line: `sent it to ${list.length === 1 ? list[0].s.name : plural(ok, 'student')}${failed.length ? `. It did not reach ${failed.join(', ')}` : ''}`, detail: { kind, sent: ok } };
    }
  };
}

// ── 4. Attendance and certificates ──────────────────────────────────────────
async function planAttendance(input, ctx) {
  const c = await classFor(input.class || (await runningId(ctx)), ctx);
  const day = text(input.date) || todayOf(ctx);
  if (!c.days.includes(day)) throw new Plain(`${day} is not a class day of the ${label(c)}.`);
  if (day > todayOf(ctx)) throw new Plain('That class has not happened yet.');
  const names = (Array.isArray(input.names) && input.names.length ? input.names : [input.who]).map(text).filter(Boolean);
  const list = [];
  if (!names.length && Number(input.id)) list.push(await findStudent(input));
  for (const n of names) list.push(await findStudent({ who: n }, c.id));
  if (!list.length) throw new Plain('Who was there?');
  const wrong = list.find((s) => s.class_id !== c.id || s.cancelled);
  if (wrong) throw new Plain(`${wrong.name} is not on the ${label(c)}.`);
  const present = input.present !== false;
  return {
    verb: `record ${list.map((s) => s.name).join(', ')} as ${present ? 'present' : 'absent'} on ${dayName(day)}`,
    run: async () => {
      for (const s of list) {
        await query(`INSERT INTO manager_hw_attendance (student_id, day, present, recorded_by) VALUES ($1,$2,$3,$4)
          ON CONFLICT (student_id, day) DO UPDATE SET present = $3, recorded_by = $4, recorded_at = now()`, [s.id, day, present, ctx.caller || null]);
      }
      return { line: `recorded ${plural(list.length, 'student')} ${present ? 'present' : 'absent'} on ${day}`, detail: { day, students: list.map((s) => s.id) } };
    }
  };
}
async function runningId(ctx) {
  const today = todayOf(ctx);
  return (await classes()).find((c) => c.start <= today && today <= c.end)?.id || '';
}

async function certificateState(ctx, classSaid) {
  const all = await classes();
  const only = classSaid ? await classFor(classSaid, ctx) : null;
  const today = todayOf(ctx);
  return (await students('NOT s.cancelled'))
    .map((s) => ({ s, c: all.find((x) => x.id === s.class_id) }))
    .filter(({ s, c }) => c && (!only || c.id === only.id) && c.end <= today && !s.cert_at)
    .map((x) => ({ ...x, n: attended(x.s, x.c) }));
}
async function certificates(input, ctx) {
  const list = await certificateState(ctx, input.class);
  const full = list.filter((x) => x.n === x.c.days.length);
  const part = list.filter((x) => x.n > 0 && x.n < x.c.days.length);
  const none = list.filter((x) => !x.n);
  return {
    headline: list.length
      ? `${full.length} with every day recorded and no certificate yet, ${part.length} part way, ${none.length} with no attendance recorded.`
      : 'No certificate is waiting: it takes a finished course.',
    rows: [...full, ...part].slice(0, 12).map((x) => `${x.s.id}: ${x.s.name}, ${x.n} of ${x.c.days.length} days`)
  };
}
async function planCertificate(input, ctx) {
  ownerOnly(ctx, 'send a certificate');
  const s = await findStudent(input);
  const c = await classOf(s);
  if (s.cancelled) throw new Plain(`${s.name} is cancelled.`);
  const n = attended(s, c);
  if (!n) throw new Plain(`I have no attendance recorded for ${s.name}, so there is no certificate.`);
  if (c.end > todayOf(ctx)) throw new Plain(`The ${label(c)} is not over until ${c.end}.`);
  if (n < c.days.length && input.missed_ok !== true) throw new Plain(`${s.name} is recorded for ${n} of ${c.days.length} days. Record the rest, or tell me to issue it anyway.`);
  if (!realEmail(s.email)) throw new Plain(`${s.name} has no email address.`);
  if (s.cert_at) throw new Plain(`${s.name} already has certificate ${s.cert_no}.`);
  const no = `RSW-${c.start.slice(0, 7).replace('-', '')}-${String(s.id).padStart(3, '0')}`;
  const body = `Hello ${first(s.name)},\n\nHere is your certificate of completion for the Appliance Repair Workshop. You can print it.\n\nRS Solutions`;
  const cert = `<div style="border:3px double #222;padding:32px;margin:22px 0;text-align:center">
<p style="letter-spacing:3px">RS SOLUTIONS</p><h2>Certificate of Completion</h2><p>This confirms that</p><h1>${esc(s.name)}</h1>
<p>completed the RS Solutions Appliance Repair Workshop,<br/>${esc(dayName(c.start))} to ${esc(dayName(c.end))}.<br/>Recorded attendance: ${n} of ${c.days.length} days.</p>
<p style="font-size:12px;color:#777">Certificate ${esc(no)}. A record of course completion. It is not a trade licence.</p></div>`;
  return {
    verb: `email ${s.name} at ${s.email} certificate ${no}, showing ${n} of ${c.days.length} days attended`,
    run: async () => {
      const r = await sendOnce('hw_cert', String(s.id), { to: s.email, subject: 'Your certificate of completion', body, html: mailHtml(body, s.email, null, cert) }, nowOf(ctx));
      if (!r.ok) throw didNotGo(r);
      await query('UPDATE manager_hw_students SET cert_no = $2, cert_at = $3 WHERE id = $1', [s.id, no, nowOf(ctx).toISOString()]);
      return { line: `sent certificate ${no} to ${s.name}`, detail: { student: s.id, certificate: no } };
    }
  };
}

// ── 5. Graduates ────────────────────────────────────────────────────────────
// A graduate is someone we recorded as having finished: a certificate sent, or every day attended on a finished course.
const graduated = (s, c, today) => !s.cancelled && c.end < today && (!!s.cert_at || attended(s, c) === c.days.length);
function followupFor(kind, s, c, input) {
  const hello = `Hello ${first(s.name)},`;
  if (kind === 'hiring') {
    return {
      subject: 'Are you looking for appliance repair work?',
      body: `${hello}\n\nYou finished our Appliance Repair Workshop. Are you interested in appliance repair work, with us or elsewhere? Reply and tell us. This is only a question, not a job offer.\n\nRS Solutions`
    };
  }
  const link = text(input.link || c.review_link);
  if (!/^https:\/\/\S+$/.test(link)) throw new Plain('What is the RS Solutions review link? I will not guess it.');
  return {
    subject: 'How was the workshop?',
    body: `${hello}\n\nThank you for taking our Appliance Repair Workshop. If you have a few minutes, an honest review helps others decide: ${link}\n\nIf anything fell short, reply and tell us.\n\nRS Solutions`
  };
}
async function graduates(input, ctx) {
  const all = await classes();
  const today = todayOf(ctx);
  const list = (await students('NOT s.cancelled')).filter((s) => { const c = all.find((x) => x.id === s.class_id); return c && graduated(s, c, today); });
  const asked = new Set((await rowsOr(`SELECT ref FROM manager_auto_sends WHERE job = 'hw_grad'`)).map((r) => r.ref));
  const interested = list.filter((s) => s.hiring_answer === 'yes');
  return {
    headline: `${plural(list.length, 'graduate')} on record, ${interested.length} interested in work.`,
    rows: list.slice(0, 12).map((s) => `${s.id}: ${s.name}, ${asked.has(`${s.id}:hiring`) ? 'asked about work' : 'not asked about work'}, ${asked.has(`${s.id}:review`) ? 'asked for a review' : 'no review ask'}${s.hiring_answer ? `, said ${s.hiring_answer}` : ''}`)
  };
}
async function planFollowup(input, ctx) {
  ownerOnly(ctx, 'follow up a graduate');
  const kind = text(input.kind);
  if (!['hiring', 'review'].includes(kind)) throw new Plain('About work, or asking for a review?');
  const s = await findStudent(input);
  const c = await classOf(s);
  const today = todayOf(ctx);
  if (!graduated(s, c, today)) throw new Plain(`${s.name} is not recorded as having finished a course.`);
  if (!realEmail(s.email)) throw new Plain(`${s.name} has no email address.`);
  const st = await status(s.email);
  if (st?.basis === 'withdrawn') throw new Plain(`${s.name} unsubscribed. I will not write to them.`);
  // A paying student is an existing customer for 24 months; otherwise it takes consent on record.
  const recent = s.paid > 0 && s.lastPaid && nowOf(ctx) - new Date(`${s.lastPaid}T12:00:00Z`) < 730 * 86400_000;
  if (!recent && !st?.allowed) throw new Plain(`I have no basis to email ${s.name}: no recent payment and no consent on record.`);
  if ((await rowsOr(`SELECT 1 FROM manager_auto_sends WHERE job = 'hw_grad' AND ref = $1`, [`${s.id}:${kind}`])).length) throw new Plain(`${s.name} has already had that one.`);
  const soon = await tooSoon(s.email, ctx);
  if (soon) throw new Plain(`${s.name} had a message on ${soon}. One every ${GAP_DAYS} days at most.`);
  const d = followupFor(kind, s, c, input);
  return {
    verb: `email ${s.name} at ${s.email}, subject "${d.subject}", saying: "${d.body}" with an unsubscribe link`,
    run: async () => {
      const r = await sendOnce('hw_grad', `${s.id}:${kind}`, { to: s.email, subject: d.subject, body: d.body, unsubscribe: true, html: mailHtml(d.body, s.email, 'you took our workshop') }, nowOf(ctx));
      if (!r.ok) throw didNotGo(r);
      return { line: `sent the ${kind} follow-up to ${s.name}`, detail: { student: s.id, kind } };
    }
  };
}
async function planHiring(input) {
  const s = await findStudent(input);
  const answer = ['yes', 'no', 'later'].includes(input.answer) ? input.answer : null;
  if (!answer) throw new Plain('Are they interested: yes, no or later?');
  return {
    verb: `record that ${s.name} said ${answer} to appliance work`,
    run: async () => {
      await query('UPDATE manager_hw_students SET hiring_answer = $2, hiring_note = $3 WHERE id = $1', [s.id, answer, text(input.note).slice(0, 400) || null]);
      return { line: `recorded ${answer} for ${s.name}`, detail: { student: s.id } };
    }
  };
}

// ── 6. What a class made ────────────────────────────────────────────────────
async function moneyReport(input, ctx) {
  ownerOnly(ctx, 'see what a class made');
  const all = await classes();
  const list = input.class ? [await classFor(input.class, ctx)] : all;
  const rows = [];
  const missing = [];
  let net = 0; let any = false;
  for (const c of list) {
    const [pay] = await rowsOr(
      `SELECT COALESCE(sum(p.amount),0)::float AS amount, count(DISTINCT p.student_id)::int AS payers
         FROM manager_hw_payments p JOIN manager_hw_students s ON s.id = p.student_id WHERE s.class_id = $1`, [c.id]);
    const costs = await rowsOr('SELECT kind, sum(amount)::float AS amount FROM manager_hw_costs WHERE class_id = $1 GROUP BY kind', [c.id]);
    if (!pay?.payers && !costs.length) { if (input.class) missing.push(`any payment or cost for the ${label(c)}`); continue; }
    any = true;
    const income = round2((pay?.amount || 0) / (1 + HST_RATE));
    const cost = round2(costs.reduce((n, x) => n + x.amount, 0));
    const left = round2(income - cost);
    net = round2(net + left);
    rows.push(`${label(c)}: ${money(income)} in before HST from ${plural(pay?.payers || 0, 'student')}, ${money(cost)} recorded costs, ${money(left)} left`);
    for (const x of costs) rows.push(`  ${x.kind.replace(/_/g, ' ')}: ${money(x.amount)}`);
    const none = COSTS.filter((k) => k !== 'other' && !costs.some((x) => x.kind === k));
    if (none.length) missing.push(`${label(c)}: no ${none.join(', ').replace(/_/g, ' ')} cost recorded`);
    const owe = (await students('s.class_id = $1 AND NOT s.cancelled', [c.id])).reduce((n, s) => n + (s.paid > 0 ? owing(s, c) || 0 : 0), 0);
    if (owe > 0) rows.push(`  still owed by students who paid something: ${money(round2(owe))}`);
  }
  return {
    headline: !any ? 'I have no payment or cost recorded for a class, so I cannot say what it made.'
      : `${missing.length ? 'At most ' : ''}${money(net)} left after recorded costs.`,
    rows, ...(missing.length ? { missing } : {}),
    note: `${NOT_HERE} Rent and your own time are not counted.`
  };
}

// ── Records ─────────────────────────────────────────────────────────────────
async function planClassSet(input, ctx) {
  ownerOnly(ctx, 'change course details');
  const code = text(input.id_new).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 30);
  const id = code || (await classFor(input.class, ctx)).id;
  const known = (await classes()).find((c) => c.id === id);
  const days = Array.isArray(input.days) && input.days.length ? [...new Set(input.days.map(text))].sort() : null;
  if (days && !days.every(isDay)) throw new Plain('Give each class date as year, month, day.');
  if (!known && !days) throw new Plain('What are the class dates?');
  const price = Number(input.price) > 0 ? round2(Number(input.price)) : null;
  const v = {
    hours: text(input.hours).slice(0, 80) || null, place: text(input.place).slice(0, 200) || null,
    join_note: text(input.join_note).slice(0, 600) || null, pay_how: text(input.pay_how).slice(0, 300) || null,
    review_link: text(input.review_link).slice(0, 300) || null
  };
  for (const k of ['join_note', 'pay_how']) if (v[k]) cleanCopy(v[k]);
  const said = [days && `dates ${days.join(', ')}`, price && `price ${money(price)} before HST`,
    ...Object.entries(v).map(([k, x]) => x && `${k.replace(/_/g, ' ')} "${x}"`)].filter(Boolean);
  if (!said.length) throw new Plain('What should change: dates, price, hours, place, joining note, how to pay, or review link?');
  return {
    verb: `record for course ${id}: ${said.join('; ')}`,
    run: async () => {
      await query(`INSERT INTO manager_hw_classes (id, days, start_date, end_date, price, hours, place, join_note, pay_how, review_link)
        VALUES ($1,$2::jsonb,$3,$4,$5,$6,$7,$8,$9,$10)
        ON CONFLICT (id) DO UPDATE SET days = COALESCE(EXCLUDED.days, manager_hw_classes.days),
          start_date = COALESCE(EXCLUDED.start_date, manager_hw_classes.start_date), end_date = COALESCE(EXCLUDED.end_date, manager_hw_classes.end_date),
          price = COALESCE(EXCLUDED.price, manager_hw_classes.price), hours = COALESCE(EXCLUDED.hours, manager_hw_classes.hours),
          place = COALESCE(EXCLUDED.place, manager_hw_classes.place), join_note = COALESCE(EXCLUDED.join_note, manager_hw_classes.join_note),
          pay_how = COALESCE(EXCLUDED.pay_how, manager_hw_classes.pay_how), review_link = COALESCE(EXCLUDED.review_link, manager_hw_classes.review_link),
          updated_at = now()`,
        [id, days ? JSON.stringify(days) : null, days?.[0] || null, days?.[days.length - 1] || null, price,
          v.hours, v.place, v.join_note, v.pay_how, v.review_link]);
      return { line: `saved the details for course ${id}`, detail: { class: id } };
    }
  };
}
async function planStudentAdd(input, ctx) {
  const name = text(input.name || input.who).slice(0, 120);
  const email = text(input.email).toLowerCase();
  const phone = text(input.phone).slice(0, 40);
  if (name.length < 2 || name.includes('@')) throw new Plain('What is their name?');
  if (email && !realEmail(email)) throw new Plain('That email address does not look right.');
  if (!email && !phone) throw new Plain('I need their email or phone number.');
  const c = await classFor(input.class, ctx);
  const total = Number(input.total) > 0 ? round2(Number(input.total)) : null;
  if (total != null) ownerOnly(ctx, 'agree a different price');
  const dup = (await students('s.class_id = $1 AND NOT s.cancelled', [c.id]))
    .find((s) => (email && s.email === email) || s.name.toLowerCase() === name.toLowerCase());
  if (dup) throw new Plain(`${dup.name} is already on the ${label(c)} as number ${dup.id}.`);
  return {
    verb: `add ${name}${email ? `, ${email}` : ''} to the ${label(c)}${total ? `, agreed total ${money(total)}` : ''}`,
    run: async () => {
      const { rows: [s] } = await query('INSERT INTO manager_hw_students (class_id, name, email, phone, agreed_total, added_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [c.id, name, email || null, phone || null, total, ctx.caller || null]);
      return { line: `added ${name} as student ${s.id}. No payment is recorded yet`, detail: { student: s.id, class: c.id } };
    }
  };
}
async function planStudentCancel(input, ctx) {
  const s = await findStudent(input);
  if (s.paid > 0) ownerOnly(ctx, 'cancel a student who has paid');
  return {
    verb: `take ${s.name} off the course${s.paid > 0 ? `. ${money(s.paid)} stays recorded as received until you record a refund` : ''}`,
    run: async () => {
      await query('UPDATE manager_hw_students SET cancelled = true WHERE id = $1', [s.id]);
      return { line: `cancelled ${s.name}. Nothing was refunded or sent`, detail: { student: s.id } };
    }
  };
}
async function planPayment(input, ctx) {
  ownerOnly(ctx, 'record a workshop payment');
  // A refund is often for somebody already cancelled, so look by number or among everyone.
  let s;
  if (input.refund && !Number(input.id)) {
    const hits = (await students()).filter((x) => x.paid > 0 && hasWords(x.name, input.who));
    if (hits.length !== 1) throw new Plain('Which student number is the refund for?');
    s = hits[0];
  } else s = await findStudent(input);
  const amount = round2(Number(input.amount));
  if (!(amount > 0)) throw new Plain('How much?');
  if (input.refund && amount > s.paid) throw new Plain(`I only have ${money(s.paid)} from ${s.name}.`);
  const c = await classOf(s);
  if (!input.refund && owing(s, c) != null && amount > owing(s, c) + 0.01) throw new Plain(`That is more than the ${money(owing(s, c))} ${s.name} owes. Check the amount.`);
  const date = text(input.date) || todayOf(ctx);
  if (!isDay(date) || date > todayOf(ctx)) throw new Plain('What day was it received?');
  const method = text(input.method).slice(0, 40) || null;
  const signed = input.refund ? -amount : amount;
  const dup = await rowsOr('SELECT 1 FROM manager_hw_payments WHERE student_id = $1 AND amount = $2 AND paid_on = $3', [s.id, signed, date]);
  if (dup.length) throw new Plain(`That ${money(amount)} on ${date} is already recorded for ${s.name}.`);
  return {
    verb: `record ${input.refund ? 'a refund of' : 'a payment of'} ${money(amount)}${method ? ` by ${method}` : ''} on ${date} for ${s.name}. No money moves`,
    run: async () => {
      await query('INSERT INTO manager_hw_payments (student_id, amount, method, paid_on) VALUES ($1,$2,$3,$4)', [s.id, signed, method, date]);
      return { line: `recorded ${money(amount)} ${input.refund ? 'refunded to' : 'from'} ${s.name}`, detail: { student: s.id, amount: signed } };
    }
  };
}
async function planCost(input, ctx) {
  ownerOnly(ctx, 'record a class cost');
  const c = await classFor(input.class, ctx);
  const kind = COSTS.includes(input.cost_kind) ? input.cost_kind : null;
  if (!kind) throw new Plain(`What was it for? ${COSTS.join(', ').replace(/_/g, ' ')}.`);
  const amount = input.amount == null ? NaN : round2(Number(input.amount));
  if (!(amount >= 0)) throw new Plain('How much, before HST? Zero if there was none.');
  const date = text(input.date) || todayOf(ctx);
  if (!isDay(date)) throw new Plain('What day?');
  const dup = await rowsOr('SELECT 1 FROM manager_hw_costs WHERE class_id = $1 AND kind = $2 AND amount = $3 AND spent_on = $4', [c.id, kind, amount, date]);
  if (dup.length) throw new Plain('That cost is already recorded.');
  return {
    verb: `record ${money(amount)} of ${kind.replace(/_/g, ' ')} cost on the ${label(c)}`,
    run: async () => {
      await query('INSERT INTO manager_hw_costs (class_id, kind, amount, note, spent_on) VALUES ($1,$2,$3,$4,$5)',
        [c.id, kind, amount, text(input.note).slice(0, 300) || null, date]);
      return { line: `recorded ${money(amount)} for ${kind.replace(/_/g, ' ')}`, detail: { class: c.id, kind, amount } };
    }
  };
}

// ── Jobs. To the office only, and they write nothing. ───────────────────────
const office = (ref, subject, lines) => [{
  ref, channel: 'email', to: SERVICE_EMAIL, subject, label: subject, body: lines.join('\n'),
  html: `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`
}];
const mondayOf = (day) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

async function unpaidJob(ctx = {}) {
  if (!hasDb()) return [];
  const list = await unpaidList(ctx);
  if (!list.length) return [];
  // Once a week.
  return office(`${mondayOf(todayOf(ctx))}:unpaid`, `${plural(list.length, 'workshop seat')} not fully paid`,
    [...list.slice(0, 20).map(({ s, c }) => `${s.id}: ${s.name}, ${label(c)}, owes ${money(owing(s, c))}`), NOT_HERE]);
}
async function classSoonJob(ctx = {}) {
  if (!hasDb()) return [];
  const today = todayOf(ctx);
  const soon = torontoToday(new Date(nowOf(ctx).getTime() + 3 * 86400_000));
  const c = (await classes()).find((x) => x.start > today && x.start <= soon);
  if (!c) return [];
  const paid = (await students('s.class_id = $1 AND NOT s.cancelled', [c.id])).filter((s) => s.paid > 0);
  const sent = new Set((await rowsOr(`SELECT ref FROM manager_auto_sends WHERE job = 'hw_remind' AND ref LIKE '%:joining:%'`)).map((r) => r.ref.split(':')[0]));
  const todo = paid.filter((s) => !sent.has(String(s.id)));
  if (!todo.length) return [];
  return office(`${c.id}:soon`, `Workshop starts ${c.start}: ${todo.length} without joining details from me`, todo.map((s) => `${s.id}: ${s.name}${s.email ? '' : ', no email'}`));
}
async function certificateJob(ctx = {}) {
  if (!hasDb()) return [];
  const ready = (await certificateState(ctx)).filter((x) => x.n === x.c.days.length);
  if (!ready.length) return [];
  return office(`${mondayOf(todayOf(ctx))}:certificates`, `${plural(ready.length, 'workshop certificate')} waiting to go`,
    ready.slice(0, 20).map((x) => `${x.s.id}: ${x.s.name}, ${label(x.c)}`));
}
export const PLANS_HW = { hw_unpaid: unpaidJob, hw_class_soon: classSoonJob, hw_certificates: certificateJob };

// ── Doors ───────────────────────────────────────────────────────────────────
const READ = { facts, reply, roster, unpaid, message: messageReport, certificates, graduates, money: moneyReport };
const PLAN = {
  class_set: planClassSet, student_add: planStudentAdd, student_cancel: planStudentCancel, payment: planPayment, cost: planCost,
  attendance: planAttendance, reply_send: planReply, remind_send: planRemind, certificate_send: planCertificate,
  followup_send: planFollowup, hiring_answer: planHiring
};

const failed = (e) => {
  if (e instanceof Plain) return { error: e.message };
  console.error('workshop failed', e?.message || e);
  return { error: `I could not work that out from the records (${e?.message || 'unknown error'}).` };
};
async function planAction(input, ctx) {
  const plan = Object.hasOwn(PLAN, input.action) ? PLAN[input.action] : null;
  if (!plan) throw new Plain(`Which one? ${ACTIONS.join(', ')}.`);
  if (!hasDb()) throw new Plain('I cannot reach the records right now.');
  if (!ctx.dry) await ensureWorkshopSchema();
  return plan(input, ctx);
}
export async function precheckHW(name, input = {}, ctx = {}) {
  if (!GATED_HW.has(name)) return null;
  try { await planAction(input, ctx); return null; } catch (e) { return failed(e); }
}
// The wiring may pass no caller here.
export async function readBackHW(name, input = {}, ctx = {}) {
  if (!GATED_HW.has(name)) return name;
  try { return (await planAction(input, { caller: 'Owner', ...ctx })).verb; }
  catch (e) { return `nothing yet, because: ${failed(e).error}`; }
}
export async function runToolHW(name, input = {}, ctx = {}, said = async () => {}) {
  try {
    if (name === 'workshop') {
      const report = Object.hasOwn(READ, input.report) ? READ[input.report] : null;
      if (!report) return { error: `Which report? One of ${REPORTS.join(', ')}.` };
      if (!hasDb()) return { error: 'I cannot reach the records right now.' };
      return { report: input.report, ...(await report(input, ctx)) };
    }
    if (name === 'workshop_do') {
      const plan = await planAction(input, ctx);
      if (ctx.dry) return { ok: true, said: `I would ${plan.verb}` };
      const r = await plan.run();
      await said(ctx.callId, ctx.dept, name, r.line, r.detail);
      return { ok: true, said: r.line };
    }
    return { error: 'Unknown tool.' };
  } catch (e) { return failed(e); }
}
