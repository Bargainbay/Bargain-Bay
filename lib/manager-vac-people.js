// The people side while the owner is away: the huddle on the team board, private
// feedback and warning notes, applicants and interview slots, a new hire's first
// week, and scheduling disputes settled by HIS rules.
//
// What already exists is used, not rebuilt: the spoken huddle and the first-week
// plan are company_insight (manager-brain-company), interview questions are
// team_insight hiring, and texting a staff member is the staff text tool.
//
// HIS LINE ONLY, both tools. A warning is a private note awaiting his review: it
// is never sent to anybody and changes nothing. Nothing here hires, rejects,
// disciplines, changes pay, access or a schedule, and nothing is deleted. The
// only things that leave are a team board post and an interview invite, each
// after his yes.
//
// Do NOT import manager-auto*, manager-tools* or manager-call here: they merge these in.
import { query, hasDb } from './db';
import { torontoToday, PICKUP_ADDRESS } from './constants';
import { findStaff } from './staff-texts';
import { openTasks } from './manager-chase';
import { runToolCO } from './manager-brain-company';
import { sendMessage } from './team-board';
import { rightsFor } from './team-board-rules';

const clean = (v, max = 300) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const fold = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && new Date(`${s}T12:00:00Z`).toJSON()?.slice(0, 10) === s;
const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
const dayWords = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${iso}T12:00:00Z`));
const plural = (k, w, many) => `${k} ${k === 1 ? w : (many || `${w}s`)}`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const all = async (sql, p) => (await query(sql, p)).rows;
const answer = (headline, rows = [], extra = {}, max = 8) => {
  const more = rows.length - max;
  return { headline, rows: rows.slice(0, max), ...(more > 0 ? { moreRows: more } : {}), ...extra };
};
const NOT_HIM = 'That is only for the owner, on his own line.';
const BOARD_KEY = 'manager:ai';

// Not memoised (a fresh test database would be skipped). Mirrors migration 0125.
export async function ensureVacPeopleSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS manager_vp_staff_notes (
      id serial PRIMARY KEY, person text NOT NULL, person_email text,
      kind text NOT NULL CHECK (kind IN ('feedback','warning')), note text NOT NULL, happened_on date NOT NULL,
      review text CHECK (review IN ('keep','set_aside')), review_note text, reviewed_at timestamptz,
      recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vp_applicants (
      id serial PRIMARY KEY, name text NOT NULL, role text, email text, licence text, experience_years numeric,
      days text[] NOT NULL DEFAULT '{}', certificates text[] NOT NULL DEFAULT '{}', start_on date, notes text,
      interview_on date, interview_time text, interview_where text, invite_subject text, invite_body text,
      invite_sent_at timestamptz, recorded_by text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE UNIQUE INDEX IF NOT EXISTS manager_vp_applicants_name ON manager_vp_applicants (lower(name));
    CREATE TABLE IF NOT EXISTS manager_vp_criteria (
      role text PRIMARY KEY, criteria jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vp_training (
      id serial PRIMARY KEY, person text NOT NULL, person_email text, role text NOT NULL, started_on date NOT NULL,
      plan jsonb NOT NULL, done jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now());
    CREATE UNIQUE INDEX IF NOT EXISTS manager_vp_training_person ON manager_vp_training (lower(person), role);
    CREATE TABLE IF NOT EXISTS manager_vp_rules (
      topic text PRIMARY KEY, method text NOT NULL, names text[] NOT NULL DEFAULT '{}', note text,
      updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS manager_vp_disputes (
      id serial PRIMARY KEY, topic text NOT NULL, about text NOT NULL, people text[] NOT NULL,
      status text NOT NULL CHECK (status IN ('ruled','held','closed')), winner text, why text,
      created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
  `);
}

// Grounds the Ontario Human Rights Code protects. Not written down, not screened on.
const PROTECTED = /\b(age|aged|ageing|years? old|year-old|too old|too young|elderly|born in|date of birth|gender|male|female|man|woman|sex|sexual\w*|gay|lesbian|trans(gender)?|race|racial|colou?r of|skin|ethnic\w*|nationality|national origin|immigrant|citizen\w*|accent|religio\w*|church|mosque|temple|hijab|turban|pray\w*|ramadan|disab\w*|handicap\w*|illness|medical|mental health|depress\w*|pregnan\w*|maternity|married|marital|divorced|single (mom|mum|mother|dad|father|parent)|kids|children|child ?care|family (status|plans?)|criminal record|pardon|canadian experience)\b/i;
const protectedProblem = (...texts) => (PROTECTED.test(texts.flat().filter(Boolean).join(' . '))
  ? 'I will not write down or judge on age, sex, race, religion, disability, family status or the like. Say it again with only what is about the job.' : null);

async function staffPerson(who) {
  const term = clean(who, 80);
  if (!term) return { error: 'Who is it?' };
  const { matches } = await findStaff(term);
  const exact = matches.filter((m) => fold(m.name) === fold(term));
  const set = exact.length ? exact : matches;
  if (!set.length) return { error: `I have no staff member or driver called ${term}.` };
  if (new Set(set.map((m) => fold(m.name))).size > 1) return { error: `Which one: ${set.map((m) => m.name).join(', ')}?` };
  return { person: set[0] };
}

// ── 29. The huddle, on the team board ───────────────────────────────────────
// Everybody reads General, so this carries no money, no customer and no absence.
export async function boardHuddle({ today, message = '' }) {
  const lines = [];
  const missing = [];
  try {
    const stops = await all(
      `SELECT j.driver_id, COALESCE(NULLIF(u.name,''), u.email) AS name, u2.name AS second
         FROM jobs j LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN users u2 ON u2.id = j.driver2_id
        WHERE j.job_date = $1::date AND j.status <> 'cancelled'`, [today]);
    const nobody = stops.filter((s) => !s.driver_id).length;
    lines.push(`Deliveries and calls today: ${stops.length}${nobody ? `, ${nobody} with no driver yet` : ''}.`);
    const per = new Map();
    for (const s of stops) for (const n of [s.driver_id ? s.name : null, s.second]) if (n) per.set(n, (per.get(n) || 0) + 1);
    if (per.size) lines.push(`On the road: ${[...per].map(([n, k]) => `${n} ${k}`).join(', ')}.`);
  } catch { missing.push('the delivery board'); }
  try {
    const per = new Map();
    for (const t of await openTasks({ today })) if (Number(t.days_late) >= 0) per.set(t.owner_name, (per.get(t.owner_name) || 0) + 1);
    if (per.size) lines.push(`Tasks due or late, check yours: ${[...per].map(([n, k]) => `${n} ${k}`).join(', ')}.`);
  } catch { missing.push('tasks'); }
  const said = clean(message, 600);
  if (said) lines.push(said);
  lines.push('Reply here with the one thing you will get done today.');
  return { title: `Morning huddle, ${dayWords(today)}`, body: lines.join('\n'), lines, missing };
}
const huddlePosted = async (title) => (await all(
  'SELECT 1 FROM team_messages WHERE author_key = $1 AND title = $2 AND deleted_at IS NULL LIMIT 1', [BOARD_KEY, title])).length > 0;

// ── 31. Applicants ──────────────────────────────────────────────────────────
const roleOf = (v) => { const s = clean(v, 40).toLowerCase(); return /driv|deliver/.test(s) ? 'driver' : /sale|\brep/.test(s) ? 'sales' : /tech|repair/.test(s) ? 'tech' : /ware|clean|floor|helper|refurb|parts/.test(s) ? 'warehouse' : null; };
const LICENCES = { g1: ['G1'], g2: ['G1', 'G2'], g: ['G1', 'G2', 'G'], dz: ['G1', 'G2', 'G', 'DZ'], az: ['G1', 'G2', 'G', 'DZ', 'AZ'] };
const licenceOf = (v) => { const s = fold(v); return s === 'none' ? 'none' : LICENCES[s] ? s.toUpperCase() : null; };
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const daysOf = (v) => [...new Set((Array.isArray(v) ? v : []).map((d) => String(d).toLowerCase().slice(0, 3)).filter((d) => DAYS.includes(d)))];
const listOf = (v) => (Array.isArray(v) ? v : []).map((x) => clean(x, 60)).filter(Boolean).slice(0, 8);
const years = (v) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > 60 ? null : Number(v));
const AI_NOTE = 'You decide. If a public posting is up and you count 25 or more employees, Ontario requires it to say AI helps screen.';
const APPLICANT = `SELECT id, name, role, email, licence, experience_years::float AS experience_years, days, certificates,
  start_on::text AS start_on, notes, interview_on::text AS interview_on, interview_time, interview_where, invite_subject, invite_body, invite_sent_at
  FROM manager_vp_applicants`;

async function applicantNamed(name) {
  const term = clean(name, 80);
  if (!term) return { error: 'Which applicant?' };
  const rows = await all(`${APPLICANT} ORDER BY id DESC`);
  const exact = rows.filter((a) => fold(a.name) === fold(term));
  const hits = exact.length ? exact : rows.filter((a) => fold(term) && fold(a.name).includes(fold(term)));
  if (!hits.length) return { error: `I have no applicant called ${term}. Tell me their details first.` };
  return hits.length > 1 ? { error: `Which one: ${hits.map((a) => a.name).join(', ')}?` } : { applicant: hits[0] };
}
const onRecord = (a) => [a.role, a.licence && `licence ${a.licence}`, a.experience_years != null && `${a.experience_years} years experience`,
  a.days?.length && `can work ${a.days.join(' ')}`, a.certificates?.length && a.certificates.join(', '), a.start_on && `can start ${a.start_on}`, a.notes].filter(Boolean).join(', ') || 'only a name';

function checks(a, c) {
  const out = [];
  const add = (label, known, ok) => out.push({ label, result: !known ? 'unknown' : ok ? 'meets' : 'does not meet' });
  if (c.licence) add(`${c.licence} licence`, !!a.licence, !!LICENCES[fold(a.licence)]?.includes(c.licence));
  if (c.experience_years != null) add(`${c.experience_years} years experience`, a.experience_years != null, a.experience_years >= c.experience_years);
  if (c.days?.length) add(`works ${c.days.join(' ')}`, !!a.days?.length, c.days.every((d) => a.days.includes(d)));
  for (const cert of c.certificates || []) add(cert, !!a.certificates?.length, a.certificates?.some((x) => fold(x).includes(fold(cert))));
  if (c.start_by) add(`start by ${c.start_by}`, !!a.start_on, a.start_on <= c.start_by);
  return out;
}
const criteriaWords = (c) => [c.licence && `${c.licence} licence`, c.experience_years != null && `${c.experience_years} years experience`,
  c.days?.length && `works ${c.days.join(' ')}`, ...(c.certificates || []), c.start_by && `start by ${c.start_by}`].filter(Boolean).join(', ');

async function screen({ input }) {
  let list;
  if (clean(input.who)) {
    const f = await applicantNamed(input.who);
    if (f.error) return f;
    list = [f.applicant];
  } else {
    const role = roleOf(input.role);
    list = (await all(`${APPLICANT} ORDER BY id`)).filter((a) => !role || a.role === role);
  }
  if (!list.length) return answer('I have no applicants on record.', []);
  const criteria = new Map((await all('SELECT role, criteria FROM manager_vp_criteria')).map((r) => [r.role, r.criteria]));
  const rows = list.map((a) => {
    const c = criteria.get(a.role);
    if (!c) return `${a.name}: no criteria set${a.role ? ` for ${a.role}` : ' (no role)'}. On record: ${onRecord(a)}.`;
    const r = checks(a, c);
    const of = (k) => r.filter((x) => x.result === k).map((x) => x.label);
    return `${a.name}: ${[['meets', of('meets')], ['does not meet', of('does not meet')], ['not known', of('unknown')]].filter(([, l]) => l.length).map(([k, l]) => `${k} ${l.join(', ')}`).join('; ')}.`;
  });
  return answer(`${plural(list.length, 'applicant')} against your job criteria.`, rows, { note: `Only what is on record, only job criteria. Nobody is ranked or turned down. ${AI_NOTE}` });
}

async function applicants() {
  const list = await all(`${APPLICANT} ORDER BY id DESC`);
  return answer(list.length ? `${plural(list.length, 'applicant')} on record.` : 'I have no applicants on record.',
    list.map((a) => `${a.name}: ${onRecord(a)}${a.interview_on ? `. Interview ${a.interview_on} ${a.interview_time}` : ''}`));
}
async function interviews({ today }) {
  const list = await all(`${APPLICANT} WHERE interview_on >= $1::date ORDER BY interview_on, interview_time`, [today]);
  return answer(list.length ? `${plural(list.length, 'interview')} booked.` : 'No interviews are booked.',
    list.map((a) => `${dayWords(a.interview_on)} ${a.interview_time}: ${a.name}${a.role ? `, ${a.role}` : ''}. Invite ${a.invite_sent_at ? 'sent' : 'NOT sent'}.`),
    { next: 'team_insight hiring has the questions to ask.' });
}

// ── 30. The private file ────────────────────────────────────────────────────
async function staffFile({ input }) {
  const waitingOnly = !clean(input.who);
  let person = null;
  if (!waitingOnly) {
    const f = await staffPerson(input.who);
    if (f.error) return f;
    person = f.person.name;
  }
  const rows = await all(`SELECT id, person, kind, note, happened_on::text AS day, review, review_note FROM manager_vp_staff_notes
     WHERE ${waitingOnly ? `kind = 'warning' AND review IS NULL` : 'lower(person) = lower($1)'} ORDER BY id DESC LIMIT 40`, waitingOnly ? [] : [person]);
  const head = waitingOnly
    ? (rows.length ? `${plural(rows.length, 'warning note')} waiting for your review.` : 'No warning notes are waiting for you.')
    : (rows.length ? `Private notes on ${person}.` : `There are no private notes on ${person}.`);
  return answer(head, rows.map((r) => `${r.id}: ${r.day} ${r.person}, ${r.kind}: ${r.note}${r.kind === 'warning' ? ` (${r.review === 'keep' ? 'you kept it' : r.review === 'set_aside' ? 'you set it aside' : 'awaiting your review'}${r.review_note ? `: ${r.review_note}` : ''})` : ''}`),
    { note: 'Private to you. Nobody has been sent any of it and it has no effect by itself. To say feedback to them, send a staff text after your yes.' });
}

// ── 32. A new hire's first week ─────────────────────────────────────────────
async function weekPlan(role) {
  const r = await runToolCO('company_insight', { report: 'trainer', role }, { caller: 'Owner' });
  return (r?.rows || []).filter((x) => /^Day \d+:/.test(x)).map((x) => x.replace(/^Day \d+:\s*/, ''));
}
const TRAINING = 'SELECT id, person, role, started_on::text AS started_on, plan, done FROM manager_vp_training';
async function trainingFor(who, role) {
  const f = await staffPerson(who);
  if (f.error) return f;
  const rows = (await all(`${TRAINING} WHERE lower(person) = lower($1) ORDER BY id DESC`, [f.person.name])).filter((t) => !role || t.role === roleOf(role));
  if (!rows.length) return { error: `${f.person.name} is not on a first-week plan. Start one first.` };
  return { training: rows[0] };
}
const doneCount = (t) => Object.keys(t.done || {}).length;
const nextDay = (t) => t.plan.map((_, i) => i + 1).find((d) => !t.done?.[d]) || null;

async function training({ input }) {
  if (clean(input.who)) {
    const f = await trainingFor(input.who, input.role);
    if (f.error) return f;
    const t = f.training;
    const next = nextDay(t);
    return answer(`${t.person}: ${doneCount(t)} of ${t.plan.length} days done${next ? `, day ${next} is next` : ', first week finished'}.`,
      t.plan.map((s, i) => `Day ${i + 1}${t.done?.[i + 1] ? ` done ${t.done[i + 1].on}${t.done[i + 1].note ? ` (${t.done[i + 1].note})` : ''}` : ''}: ${s}`), { role: t.role, started: t.started_on });
  }
  const list = await all(`${TRAINING} ORDER BY id DESC LIMIT 20`);
  return answer(list.length ? `${plural(list.length, 'first-week plan')}.` : 'Nobody is on a first-week plan.',
    list.map((t) => `${t.person} (${t.role}): ${doneCount(t)} of ${t.plan.length}, started ${t.started_on}`));
}

// ── 33. Scheduling disputes, by his rules ───────────────────────────────────
const TOPICS = ['time_off', 'weekend', 'shift', 'run', 'other'];
const METHODS = { first_asked: 'whoever asked first', take_turns: 'take turns', priority_order: 'your order of names', ask_me: 'hold it for you' };
const topicOf = (v) => (TOPICS.includes(v) ? v : null);
const topicWords = (t) => t.replace(/_/g, ' ');

async function judgeDispute(topic, claims) {
  const hold = (why) => ({ status: 'held', winner: null, why });
  const rule = (await all('SELECT method, names, note FROM manager_vp_rules WHERE topic = $1', [topic]))[0];
  if (!rule) return hold(`you have set no rule for ${topicWords(topic)}`);
  const won = (winner) => ({ status: 'ruled', winner, why: `your rule for ${topicWords(topic)}: ${METHODS[rule.method]}` });
  if (rule.method === 'first_asked') {
    if (claims.some((c) => !isDay(c.asked_on))) return hold('I do not know the day each of them asked');
    const sorted = [...claims].sort((a, b) => a.asked_on.localeCompare(b.asked_on));
    return sorted[0].asked_on === sorted[1].asked_on ? hold('they asked on the same day') : won(sorted[0].who);
  }
  if (rule.method === 'priority_order') {
    const place = claims.map((c) => ({ who: c.who, at: rule.names.findIndex((n) => fold(n) === fold(c.who)) }));
    if (place.some((p) => p.at < 0)) return hold('not everybody in it is in your order of names');
    return won(place.sort((a, b) => a.at - b.at)[0].who);
  }
  if (rule.method === 'take_turns') {
    const past = await all(`SELECT winner, people, id FROM manager_vp_disputes WHERE topic = $1 AND winner IS NOT NULL ORDER BY id DESC LIMIT 200`, [topic]);
    const last = claims.map((c) => ({ who: c.who, id: past.find((p) => fold(p.winner) === fold(c.who))?.id || 0 })).sort((a, b) => a.id - b.id);
    return last[0].id === last[1].id ? hold('there is no earlier turn on record to go by') : won(last[0].who);
  }
  return hold('your rule is to ask you');
}

async function claimsFrom(input) {
  const raw = Array.isArray(input.claims) ? input.claims.slice(0, 4) : [];
  const out = [];
  for (const c of raw) {
    const f = await staffPerson(c?.who);
    if (f.error) return f;
    if (!out.some((x) => x.who === f.person.name)) out.push({ who: f.person.name, asked_on: c.asked_on });
  }
  return out.length < 2 ? { error: 'Who are the two who want the same thing?' } : { claims: out };
}

async function scheduling() {
  const rules = await all('SELECT topic, method, names, note FROM manager_vp_rules ORDER BY topic');
  const held = await all(`SELECT id, topic, about, people, why FROM manager_vp_disputes WHERE status = 'held' ORDER BY id`);
  return answer(held.length ? `${plural(held.length, 'dispute')} waiting for you.` : rules.length ? 'No dispute is waiting.' : 'You have set no scheduling rules, so I would hold every dispute for you.',
    [...held.map((d) => `Waiting ${d.id}: ${d.about}, ${d.people.join(' and ')}. Held because ${d.why}.`),
      ...rules.map((r) => `Rule, ${topicWords(r.topic)}: ${METHODS[r.method]}${r.names.length ? ` (${r.names.join(', ')})` : ''}${r.note ? `. ${r.note}` : ''}`)], {}, 10);
}

// ── Writes: one plan each, shared by the check, the read-back and the doing ──
// { error } or { line, said, log?, run }.
const PLANS = {
  async post_huddle(input, { today }) {
    const h = await boardHuddle({ today, message: input.note });
    if (await huddlePosted(h.title)) return { error: 'Today\'s huddle is already on the team board.' };
    return {
      line: `post this to the General team board, where all staff see it: ${h.lines.join(' ')}`,
      said: 'the huddle is on the team board',
      run: async () => {
        const r = await sendMessage({ key: BOARD_KEY, name: 'Manager (AI)', rights: rightsFor(['admin']) }, { channel: 'general', kind: 'post', title: h.title, body: h.body });
        return r.ok ? null : { error: r.error };
      }
    };
  },
  record_feedback: (input, ctx) => staffNote('feedback', input, ctx),
  record_warning: (input, ctx) => staffNote('warning', input, ctx),
  async review_warning(input) {
    const w = (await all(`SELECT id, person, note FROM manager_vp_staff_notes WHERE id = $1 AND kind = 'warning' AND review IS NULL`, [Number(input.id) || 0]))[0];
    if (!w) return { error: 'That warning is not waiting for your review.' };
    if (!['keep', 'set_aside'].includes(input.verdict)) return { error: 'Keep it on file, or set it aside?' };
    const note = clean(input.note, 500);
    return {
      line: `${input.verdict === 'keep' ? 'keep' : 'set aside'} the warning note on ${w.person}: ${w.note}. Nobody is told`,
      said: input.verdict === 'keep' ? 'kept on file' : 'set aside', log: 'reviewed a private note',
      run: () => query('UPDATE manager_vp_staff_notes SET review = $2, review_note = $3, reviewed_at = now() WHERE id = $1', [w.id, input.verdict, note || null]).then(() => null)
    };
  },
  async add_applicant(input, { by }) {
    const name = clean(input.who, 80);
    if (!name) return { error: 'What is the applicant\'s name?' };
    const email = clean(input.email, 120).toLowerCase();
    if (email && !/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) return { error: 'That email address does not look right.' };
    const a = {
      name, role: roleOf(input.role), email: email || null, licence: licenceOf(input.licence), experience_years: years(input.experience_years),
      days: daysOf(input.days), certificates: listOf(input.certificates), start_on: isDay(input.start_on) ? input.start_on : null, notes: clean(input.note, 600) || null
    };
    const bad = protectedProblem(a.notes, a.certificates);
    if (bad) return { error: bad };
    const words = `${name}: ${onRecord(a)}`;
    return {
      line: `save this applicant, ${words}${a.email ? `, email ${a.email}` : ''}`, said: `saved ${name}`,
      run: () => query(
        `INSERT INTO manager_vp_applicants (name, role, email, licence, experience_years, days, certificates, start_on, notes, recorded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10)
         ON CONFLICT (lower(name)) DO UPDATE SET role = COALESCE(EXCLUDED.role, manager_vp_applicants.role), email = COALESCE(EXCLUDED.email, manager_vp_applicants.email),
           licence = COALESCE(EXCLUDED.licence, manager_vp_applicants.licence), experience_years = COALESCE(EXCLUDED.experience_years, manager_vp_applicants.experience_years),
           days = CASE WHEN cardinality(EXCLUDED.days) > 0 THEN EXCLUDED.days ELSE manager_vp_applicants.days END,
           certificates = CASE WHEN cardinality(EXCLUDED.certificates) > 0 THEN EXCLUDED.certificates ELSE manager_vp_applicants.certificates END,
           start_on = COALESCE(EXCLUDED.start_on, manager_vp_applicants.start_on), notes = COALESCE(EXCLUDED.notes, manager_vp_applicants.notes)`,
        [a.name, a.role, a.email, a.licence, a.experience_years, a.days, a.certificates, a.start_on, a.notes, by]).then(() => null)
    };
  },
  async set_criteria(input) {
    const role = roleOf(input.role);
    if (!role) return { error: 'Which role: driver, sales, warehouse or tech?' };
    const bad = protectedProblem(input.certificates, input.note);
    if (bad) return { error: bad };
    const licence = licenceOf(input.licence);
    const c = {
      ...(licence && licence !== 'none' ? { licence } : {}),
      ...(years(input.experience_years) != null ? { experience_years: years(input.experience_years) } : {}),
      ...(daysOf(input.days).length ? { days: daysOf(input.days) } : {}),
      ...(listOf(input.certificates).length ? { certificates: listOf(input.certificates) } : {}),
      ...(isDay(input.start_on) ? { start_by: input.start_on } : {})
    };
    if (!Object.keys(c).length) return { error: 'What does the job need: licence, years of experience, days, certificates or a start date?' };
    return {
      line: `screen ${role} applicants on: ${criteriaWords(c)}`, said: `${role} criteria saved`,
      run: () => query(`INSERT INTO manager_vp_criteria (role, criteria) VALUES ($1,$2::jsonb) ON CONFLICT (role) DO UPDATE SET criteria = EXCLUDED.criteria, updated_at = now()`, [role, JSON.stringify(c)]).then(() => null)
    };
  },
  async book_interview(input, { today }) {
    const f = await applicantNamed(input.who);
    if (f.error) return f;
    const a = f.applicant;
    if (!isDay(input.day) || !isTime(input.time) || input.day < today) return { error: 'Which day and time? Today or later.' };
    const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const clash = (await all(`${APPLICANT} WHERE interview_on = $1::date AND id <> $2`, [input.day, a.id])).find((x) => Math.abs(mins(x.interview_time) - mins(input.time)) < 45);
    if (clash) return { error: `${clash.name} is already booked at ${clash.interview_time} that day.` };
    const where = clean(input.where, 160) || PICKUP_ADDRESS;
    const subject = `Interview on ${dayWords(input.day)} at ${input.time}`;
    const body = `Hi ${a.name.split(' ')[0]},\n\nThank you for applying${a.role ? ` for the ${a.role} role` : ''}. We would like to meet you on ${dayWords(input.day)} at ${input.time} (Toronto time) at ${where}.\n\nPlease reply to confirm, or suggest another time. If you need any accommodation for the interview, tell us and we will arrange it.\n\nThank you`;
    return {
      line: `book ${a.name} for ${dayWords(input.day)} at ${input.time}, at ${where}, and draft the invite. Nothing is sent yet`,
      said: `booked ${a.name}; the invite is drafted, not sent`,
      run: () => query('UPDATE manager_vp_applicants SET interview_on = $2::date, interview_time = $3, interview_where = $4, invite_subject = $5, invite_body = $6, invite_sent_at = NULL WHERE id = $1',
        [a.id, input.day, input.time, where, subject, body]).then(() => null)
    };
  },
  async send_invite(input, { today, mail }) {
    const f = await applicantNamed(input.who);
    if (f.error) return f;
    const a = f.applicant;
    if (!a.invite_body || a.interview_on < today) return { error: `${a.name} has no upcoming interview booked. Book it first.` };
    if (a.invite_sent_at) return { error: `${a.name}'s invite has already gone.` };
    if (!a.email) return { error: `I have no email address for ${a.name}.` };
    return {
      line: `email ${a.name} at ${a.email}: "${a.invite_subject}", at ${a.interview_where}`, said: `invite emailed to ${a.name}`,
      run: async () => {
        const send = mail || (await import('./email')).sendEmail;
        const r = await send({ to: a.email, subject: a.invite_subject, html: `<p>${esc(a.invite_body).replace(/\n/g, '<br>')}</p>` });
        if (!r?.ok) return { error: `The email did not go (${r?.reason || r?.error || 'send failed'}).` };
        await query('UPDATE manager_vp_applicants SET invite_sent_at = now() WHERE id = $1', [a.id]);
        return null;
      }
    };
  },
  async start_training(input, { today }) {
    const f = await staffPerson(input.who);
    if (f.error) return f;
    const role = roleOf(input.role);
    if (!role) return { error: 'Which role: driver, sales, warehouse or tech?' };
    if ((await all('SELECT 1 FROM manager_vp_training WHERE lower(person) = lower($1) AND role = $2', [f.person.name, role])).length) return { error: `${f.person.name} is already on the ${role} first week.` };
    const plan = await weekPlan(role);
    if (!plan.length) return { error: 'I could not read the first-week plan.' };
    const from = isDay(input.day) ? input.day : today;
    return {
      line: `start ${f.person.name} on the ${plan.length}-day ${role} first week from ${from}, and track it. Nothing is sent to them`,
      said: `${f.person.name} started. Day 1: ${plan[0]}`,
      run: () => query('INSERT INTO manager_vp_training (person, person_email, role, started_on, plan) VALUES ($1,$2,$3,$4::date,$5::jsonb)',
        [f.person.name, f.person.email || null, role, from, JSON.stringify(plan)]).then(() => null)
    };
  },
  async tick_day(input, { today }) {
    const f = await trainingFor(input.who, input.role);
    if (f.error) return f;
    const t = f.training;
    const d = input.number === undefined ? nextDay(t) : Math.trunc(Number(input.number));
    if (!d || !t.plan[d - 1]) return { error: d ? `The plan has ${t.plan.length} days.` : `${t.person} has finished the first week.` };
    if (t.done?.[d]) return { error: `Day ${d} is already ticked.` };
    const note = clean(input.note, 300);
    const bad = protectedProblem(note);
    if (bad) return { error: bad };
    return {
      line: `tick day ${d} done for ${t.person}${note ? `, with the note: ${note}` : ''}`,
      said: `day ${d} ticked for ${t.person}${t.plan[d] ? `. Next: ${t.plan[d]}` : ''}`,
      run: () => query('UPDATE manager_vp_training SET done = done || $2::jsonb WHERE id = $1', [t.id, JSON.stringify({ [d]: { on: today, note } })]).then(() => null)
    };
  },
  async set_rule(input) {
    const topic = topicOf(input.topic);
    if (!topic) return { error: `Which kind: ${TOPICS.map(topicWords).join(', ')}?` };
    if (!Object.hasOwn(METHODS, input.method)) return { error: 'How should it be settled: who asked first, take turns, your order of names, or ask you?' };
    const names = [];
    if (input.method === 'priority_order') {
      for (const n of listOf(input.order)) {
        const f = await staffPerson(n);
        if (f.error) return f;
        names.push(f.person.name);
      }
      if (names.length < 2) return { error: 'Give me the order of names.' };
    }
    const note = clean(input.note, 300);
    const bad = protectedProblem(note);
    if (bad) return { error: bad };
    return {
      line: `set your rule for ${topicWords(topic)}: ${METHODS[input.method]}${names.length ? `, ${names.join(' then ')}` : ''}`, said: 'rule saved',
      run: () => query(`INSERT INTO manager_vp_rules (topic, method, names, note) VALUES ($1,$2,$3,$4)
        ON CONFLICT (topic) DO UPDATE SET method = EXCLUDED.method, names = EXCLUDED.names, note = EXCLUDED.note, updated_at = now()`, [topic, input.method, names, note || null]).then(() => null)
    };
  },
  async settle_dispute(input) {
    const topic = topicOf(input.topic);
    if (!topic) return { error: `Which kind: ${TOPICS.map(topicWords).join(', ')}?` };
    const about = clean(input.about, 200);
    if (!about) return { error: 'What do they both want?' };
    const c = await claimsFrom(input);
    if (c.error) return c;
    const people = c.claims.map((x) => x.who);
    const open = (await all(`SELECT people FROM manager_vp_disputes WHERE topic = $1 AND lower(about) = lower($2)`, [topic, about]))
      .some((d) => people.every((p) => d.people.includes(p)));
    if (open) return { error: 'That one is already written down.' };
    const j = await judgeDispute(topic, c.claims);
    const outcome = j.status === 'ruled' ? `${j.winner} gets ${about}, by ${j.why}` : `hold ${about} between ${people.join(' and ')} for you, because ${j.why}`;
    return {
      line: `record this: ${outcome}. No schedule changes and nobody is told`, said: outcome,
      run: () => query('INSERT INTO manager_vp_disputes (topic, about, people, status, winner, why) VALUES ($1,$2,$3,$4,$5,$6)', [topic, about, people, j.status, j.winner, j.why]).then(() => null)
    };
  },
  async close_dispute(input) {
    const d = (await all(`SELECT id, about, people FROM manager_vp_disputes WHERE id = $1 AND status = 'held'`, [Number(input.id) || 0]))[0];
    if (!d) return { error: 'That dispute is not waiting for you.' };
    const winner = d.people.find((p) => fold(input.who) && fold(p).includes(fold(input.who)));
    if (!winner) return { error: `Who gets it: ${d.people.join(' or ')}?` };
    return {
      line: `record your decision: ${winner} gets ${d.about}. No schedule changes and nobody is told`, said: `${winner} gets ${d.about}`,
      run: () => query(`UPDATE manager_vp_disputes SET status = 'closed', winner = $2, closed_at = now() WHERE id = $1`, [d.id, winner]).then(() => null)
    };
  }
};

async function staffNote(kind, input, { today, by }) {
  const f = await staffPerson(input.who);
  if (f.error) return f;
  const note = clean(input.note, 1000);
  if (!note) return { error: 'What happened?' };
  const bad = protectedProblem(note);
  if (bad) return { error: bad };
  const on = isDay(input.day) && input.day <= today ? input.day : today;
  const warn = kind === 'warning';
  return {
    line: `save a private ${warn ? 'warning note, waiting for your review,' : 'feedback note'} on ${f.person.name}: ${note}. It is not sent to them`,
    said: `private ${kind} note on ${f.person.name} saved${warn ? ', waiting for your review' : ''}. Not sent`,
    log: 'saved a private note',
    run: () => query('INSERT INTO manager_vp_staff_notes (person, person_email, kind, note, happened_on, recorded_by) VALUES ($1,$2,$3,$4,$5::date,$6)',
      [f.person.name, f.person.email || null, kind, note, on, by]).then(() => null)
  };
}

const REPORTS = {
  board_huddle: async ({ today }) => {
    const h = await boardHuddle({ today });
    return answer((await huddlePosted(h.title)) ? 'Today\'s huddle is already on the board.' : 'This is what I would post. Not posted yet.', h.lines, { missing: h.missing });
  },
  staff_file: staffFile, applicants, screen, interviews, training, scheduling
};

async function planFor(input, ctx) {
  const make = Object.hasOwn(PLANS, input.action) ? PLANS[input.action] : null;
  if (!make) return { error: 'What should I do?' };
  await ensureVacPeopleSchema();
  return make(input, { today: torontoToday(ctx.now || new Date()), by: ctx.caller || 'Owner', mail: ctx.mail });
}

// ── The two tools ───────────────────────────────────────────────────────────
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const pick = (values, description) => ({ type: 'string', enum: values, description });
const strs = (description) => ({ type: 'array', items: { type: 'string' }, description });

export const TOOLS_VP = [
  {
    name: 'people_cover',
    description: 'Read only, HIS line. board_huddle (preview of the team board post); staff_file (private notes, warnings to review); applicants; screen (job criteria only); interviews; training (first-week progress); scheduling (his rules, held disputes).',
    input_schema: { type: 'object', properties: { report: pick(Object.keys(REPORTS), 'Which one.'), who: str('Staff or applicant name.'), role: str('driver, sales, warehouse or tech.') }, required: ['report'] }
  },
  {
    name: 'people_cover_act',
    description: 'After his yes, HIS line. Post the huddle; private feedback or warning note (never sent); applicants, criteria, interview slot, send invite; first-week start and tick; scheduling rules and disputes. Never hires, fires or disciplines.',
    input_schema: {
      type: 'object',
      properties: {
        action: pick(Object.keys(PLANS), 'What to do.'),
        who: str('Staff or applicant. close_dispute: who gets it.'),
        note: str('His words. post_huddle: one extra line for everybody.'),
        day: str('YYYY-MM-DD: interview day, training start, or when it happened.'),
        time: str('book_interview: HH:MM, 24 hour.'),
        where: str('book_interview. Default the warehouse.'),
        id: numb('review_warning, close_dispute.'),
        verdict: pick(['keep', 'set_aside'], 'review_warning.'),
        role: str('driver, sales, warehouse or tech.'),
        email: str('add_applicant.'),
        licence: str('G1, G2, G, DZ, AZ or none.'),
        experience_years: numb('Has, or needed for set_criteria.'),
        days: strs('mon..sun: can work, or must work.'),
        certificates: strs('Job certificates held or needed.'),
        start_on: str('YYYY-MM-DD: can start, or must start by.'),
        number: numb('tick_day: which day, default the next.'),
        topic: pick(TOPICS, 'set_rule, settle_dispute.'),
        method: pick(Object.keys(METHODS), 'set_rule.'),
        order: strs('set_rule priority_order: names, first wins.'),
        about: str('settle_dispute: the day or thing both want.'),
        claims: { type: 'array', description: 'settle_dispute.', items: { type: 'object', properties: { who: str('Name.'), asked_on: str('YYYY-MM-DD they asked, only if known.') }, required: ['who'] } }
      },
      required: ['action']
    }
  }
];
export const NAMES_VP = new Set(TOOLS_VP.map((t) => t.name));
export const GATED_VP = new Set(['people_cover_act']);

// Asked before the read-back, so a problem is raised before he is asked for a yes.
export async function precheckVP(name, input = {}, ctx = {}) {
  if (name !== 'people_cover_act' || !hasDb()) return null;
  if ((ctx.caller || '') !== 'Owner') return { error: NOT_HIM };
  const p = await planFor(input, ctx);
  return p.error ? { error: p.error } : null;
}

export async function readBackVP(name, input = {}, ctx = {}) {
  if (name !== 'people_cover_act') return name;
  try {
    const p = await planFor(input, { caller: 'Owner', ...ctx });
    return p.error ? `change nothing, because: ${p.error}` : p.line;
  } catch (e) {
    console.error('people read-back failed', e?.message || e);
    return String(input.action || 'do that').replace(/_/g, ' ');
  }
}

export async function runToolVP(name, input = {}, ctx = {}, said = async () => {}) {
  if (!NAMES_VP.has(name)) return { error: 'Unknown tool.' };
  if ((ctx.caller || '') !== 'Owner') return { error: NOT_HIM };
  if (!hasDb()) return { error: 'I cannot reach the records right now.' };
  try {
    if (name === 'people_cover') {
      const report = Object.hasOwn(REPORTS, input.report) ? REPORTS[input.report] : null;
      if (!report) return { error: 'Which one do you want?' };
      await ensureVacPeopleSchema();
      return await report({ today: torontoToday(ctx.now || new Date()), input });
    }
    const p = await planFor(input, ctx);
    if (p.error) return { error: p.error };
    if (ctx.dry) return { ok: true, said: `practice only, nothing sent or saved: would ${p.line}` };
    const failed = await p.run();
    if (failed) return failed;
    await said(ctx.callId, ctx.dept, input.action, p.log || p.said, {});
    return { ok: true, said: p.said };
  } catch (e) {
    console.error(`${name} failed`, e?.message || e);
    return { error: 'I could not work that out from the records.' };
  }
}
