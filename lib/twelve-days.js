// 12 Days of Giveaways: the entrant checklist and the daily draw.
import { randomInt } from 'node:crypto';
import { query, withTransaction } from './db';
import { torontoToday } from './constants';
import { DRAW_DATES, ENTRY_OPENS, LAST_DRAW, RULE_FIELDS, normHandle, ticketsOn, qualified, readReply, ANSWER_HOURS } from './twelve-days-rules';
import { getSetting } from './settings';

const COLS = `id, handle, note, ${RULE_FIELDS.map((f) => `${f}::text AS ${f}`).join(', ')}`;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

function ruleDate(v) {
  if (!isDay(v)) throw new Error('Pick the date it was done.');
  if (v < ENTRY_OPENS || v > LAST_DRAW) throw new Error(`The date must be between ${ENTRY_OPENS} and ${LAST_DRAW}.`);
  return v;
}

export async function overview() {
  const { rows: entrants } = await query(`SELECT ${COLS} FROM twelve_days_entrants ORDER BY id DESC`);
  const { rows: draws } = await query(
    `SELECT d.id, d.draw_date::text AS draw_date, d.status, d.question, d.answer, d.entries, d.pot, d.entrant_id, e.handle
       FROM twelve_days_draws d JOIN twelve_days_entrants e ON e.id = d.entrant_id ORDER BY d.draw_date, d.id`);
  const live = await pendingAnswers().catch(() => ({ pending: [], feed: null }));
  return { entrants, draws, today: torontoToday(), answers: live.pending, feed: live.feed };
}

/** Winners who have been asked the skill question and not settled: what they wrote back, whether it
 *  holds the right number, and how long is left. Read from the Instagram messages the site stores
 *  (webhook, plus the five-minute pull in lib/instagram.js), so it is live whenever Instagram is. */
export async function pendingAnswers({ now = new Date() } = {}) {
  const { rows } = await query(
    `SELECT d.id, d.draw_date::text AS draw_date, d.question, d.answer, d.drawn_at, e.handle
       FROM twelve_days_draws d JOIN twelve_days_entrants e ON e.id = d.entrant_id
      WHERE d.status = 'selected' ORDER BY d.draw_date, d.id`);
  const pending = [];
  for (const d of rows) {
    const { rows: msgs } = await query(
      `SELECT m.source, m.body, m.at FROM ig_messages m JOIN ig_threads t ON t.igsid = m.igsid
        WHERE lower(t.username) = lower($1) ORDER BY m.at, m.id`, [d.handle]).catch(() => ({ rows: [] }));
    // The clock starts when we asked, not when the name was drawn.
    const asked = [...msgs].reverse().find((m) => m.source === 'person' && /skill-testing/i.test(m.body || '') && new Date(m.at) >= new Date(d.drawn_at));
    const since = new Date(asked ? asked.at : d.drawn_at);
    const replies = msgs.filter((m) => m.source === 'customer' && new Date(m.at) > since);
    const read = readReply(replies.map((m) => m.body).join(' '), d.answer);
    const deadline = new Date(since.getTime() + ANSWER_HOURS * 3600000);
    pending.push({
      id: d.id, handle: d.handle, day: d.draw_date, question: d.question, answer: d.answer,
      asked_at: asked ? new Date(asked.at).toISOString() : null, since: since.toISOString(), deadline: deadline.toISOString(),
      hours_left: Math.round((deadline - now) / 360000) / 10,
      replied: replies.length > 0, replies: replies.slice(-3).map((m) => ({ at: new Date(m.at).toISOString(), text: String(m.body || '(attachment)').slice(0, 300) })),
      ...read,
      verdict: !replies.length ? 'no reply yet' : read.answered ? 'replied with the right answer' : 'replied, answer not found in it'
    });
  }
  let feed = null;
  try { feed = JSON.parse(await getSetting('instagram_last_pull', 'null')); } catch { /* no pull recorded yet */ }
  return { pending, feed };
}

export async function addEntrant(handle, who) {
  const h = normHandle(handle);
  if (!h) throw new Error('That is not an Instagram handle.');
  const { rowCount, rows } = await query(
    `INSERT INTO twelve_days_entrants (handle, created_by) VALUES ($1, $2) ON CONFLICT (lower(handle)) DO NOTHING RETURNING id`, [h, who]);
  if (!rowCount && !rows?.length) throw new Error(`@${h} is already on the list.`);
  return { handle: h };
}

/** Someone who bought from us, entered by name only. */
export async function addBuyer(name, date, who) {
  const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (n.length < 2) throw new Error('Type the buyer\u2019s name.');
  const { rows } = await query(
    `INSERT INTO twelve_days_entrants (handle, note, created_by) VALUES ($1, $2, $3) ON CONFLICT (lower(handle)) DO NOTHING RETURNING id`,
    [n, `bought:${ruleDate(date)}`, who]);
  if (!rows.length) throw new Error(`${n} is already on the list.`);
  return { name: n };
}

export async function setRule(id, field, date, who) {
  if (!RULE_FIELDS.includes(field)) throw new Error('Unknown rule.');
  const value = date ? ruleDate(date) : null;
  const { rowCount } = await query(
    `UPDATE twelve_days_entrants SET ${field} = $1, updated_by = $2, updated_at = now() WHERE id = $3 RETURNING id`, [value, who, Number(id)]);
  if (!rowCount) throw new Error('Entrant not found.');
}

export async function removeEntrant(id) {
  const { rows } = await query(`SELECT 1 FROM twelve_days_draws WHERE entrant_id = $1`, [Number(id)]);
  if (rows.length) throw new Error('This person has been drawn, so they stay on record.');
  await query(`DELETE FROM twelve_days_entrants WHERE id = $1`, [Number(id)]);
}

function skillQuestion() {
  const a = 3 + randomInt(7), b = 3 + randomInt(7), c = 5 + randomInt(15), d = 1 + randomInt(9);
  return { question: `(${a} x ${b}) + ${c} - ${d}`, answer: a * b + c - d };
}

/** One draw per day, after the day has ended. Anyone already selected or a winner is out; forfeited too. */
export async function draw(day, who) {
  if (!DRAW_DATES.includes(day)) throw new Error('That is not a draw day.');
  if (day >= torontoToday()) throw new Error(`The ${day} draw opens the day after, once entries for that day have closed.`);
  return withTransaction(async (client) => {
    const live = await client.query(`SELECT 1 FROM twelve_days_draws WHERE draw_date = $1 AND status <> 'forfeited'`, [day]);
    if (live.rows.length) throw new Error('That day already has a name drawn. Forfeit it first to redraw.');
    const { rows } = await client.query(`SELECT ${COLS} FROM twelve_days_entrants WHERE id NOT IN (SELECT entrant_id FROM twelve_days_draws) ORDER BY id`);
    const pool = rows.filter((e) => qualified(e, day));
    const pot = pool.reduce((n, e) => n + ticketsOn(e, day), 0);
    if (!pot) throw new Error('Nobody has completed all three rules by that day.');
    let pick = randomInt(pot), chosen = pool[0];
    for (const e of pool) { pick -= ticketsOn(e, day); if (pick < 0) { chosen = e; break; } }
    const q = skillQuestion();
    await client.query(
      `INSERT INTO twelve_days_draws (draw_date, entrant_id, question, answer, entries, pot, drawn_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [day, chosen.id, q.question, q.answer, ticketsOn(chosen, day), pot, who]);
    return { handle: chosen.handle, ...q };
  });
}

export async function resolveDraw(id, outcome, who) {
  if (!['winner', 'forfeited'].includes(outcome)) throw new Error('Unknown outcome.');
  const { rowCount } = await query(
    `UPDATE twelve_days_draws SET status = $1, resolved_by = $2, resolved_at = now() WHERE id = $3 AND status = 'selected' RETURNING id`,
    [outcome, who, Number(id)]);
  if (!rowCount) throw new Error('That draw has already been settled.');
}
