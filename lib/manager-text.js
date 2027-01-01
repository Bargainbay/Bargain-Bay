// Texting the Manager, and the text he gets when a call did not really happen.
//
// Only the numbers that may ring in (lib/manager-policy CALLERS) are answered. A
// text conversation is a manager_calls row with trigger 'text', so it has the same
// tools, the same read-back-then-yes rule as a call.
import { query, hasDb } from './db';
import { getSetting } from './settings';
import { sendSms } from './sms';
import { torontoToday } from './constants';
import { callerFor } from './manager-policy';
import { ensureManagerSchema, managerTurn, getCall, managerTarget } from './manager-call';
import { scanIssues } from './manager-issues';
import { latestReview } from './exec';
import { fallbackText } from './manager-rules';
import { readPhotoGG, keepPhotoGG } from './manager-grow-gaps';

const THREAD_HOURS = 6;

// Twilio retries a webhook it did not hear back from: each message is taken once.
export async function claimText(sid) {
  await ensureManagerSchema();
  if (!sid) return true;
  const { rows } = await query('INSERT INTO manager_texts (sid) VALUES ($1) ON CONFLICT DO NOTHING RETURNING sid', [String(sid)]);
  return rows.length > 0;
}

async function threadFor(from, name) {
  const { rows } = await query(
    `SELECT id FROM manager_calls WHERE trigger = 'text' AND caller = $1
       AND COALESCE(ended_at, started_at) > now() - ($2::int * interval '1 hour') ORDER BY id DESC LIMIT 1`, [name, THREAD_HOURS]);
  if (rows[0]) return rows[0].id;
  const found = await scanIssues().catch(() => ({ issues: [], hidden: [] }));
  const { rows: [row] } = await query(
    `INSERT INTO manager_calls (to_number, trigger, status, issues, caller, answered_at)
     VALUES ($1, 'text', 'answered', $2::jsonb, $3, now()) RETURNING id`,
    [from, JSON.stringify({ list: found.issues, hidden: found.hidden?.length || 0 }), name]);
  return row.id;
}

export async function answerText({ from, body, send = sendSms, turn = managerTurn } = {}) {
  const who = callerFor(from);
  if (!who || !hasDb()) return { ok: false };
  await ensureManagerSchema();
  let say;
  try {
    const id = await threadFor(from, who.name);
    ({ say } = await turn(id, body));
    await query('UPDATE manager_calls SET ended_at = now() WHERE id = $1', [id]);
  } catch (e) {
    console.error('manager text failed', e?.message || e);
    say = 'Something went wrong at my end. Please send that again, or call me.';
  }
  await send({ to: from, body: say });
  return { ok: true, say };
}

// A texted photo. HIS number only. A photo sent to be read is read and answered. A photo
// sent WITH an order ("remove this model from the website") is an ordinary turn on HIS
// typed words; only codes read off the picture (model, SKU, invoice, phone) go with them.
// Sentences in a picture never reach that turn, so they cannot make anything happen.
export async function answerPhoto({ from, body = '', media = [], send = sendSms, read = readPhotoGG, turn = managerTurn } = {}) {
  const who = callerFor(from);
  if (!who || !hasDb()) return { ok: false };
  await ensureManagerSchema();
  let say;
  try {
    if (who.name !== 'Owner') say = 'I only read photos from the owner\'s number.';
    else {
      const r = await read({ media, caption: body });
      say = r.say;
      const id = await threadFor(from, who.name);
      if (r.kind === 'do') {
        // Dropped BEFORE the turn: an order sent with a photo is never the "yes" to an earlier question.
        await query('UPDATE manager_calls SET pending = NULL WHERE id = $1', [id]);
        ({ say } = await turn(id, body, { note: r.note }));
        await query('UPDATE manager_calls SET ended_at = now() WHERE id = $1', [id]);
        await keepPhotoGG({ callId: id, kind: r.kind, caption: body, say });
        await send({ to: from, body: say.slice(0, 1500) });
        return { ok: true, say };
      }
      await keepPhotoGG({ callId: id, kind: r.kind, caption: body, say });
      // Into the thread, so "quote that" or "which one is it" has something to go on.
      // A waiting question is dropped: a "yes" after a photo is not about it.
      await query('UPDATE manager_calls SET log = log || $2::jsonb, pending = NULL, ended_at = now() WHERE id = $1', [id, JSON.stringify([
        { role: 'user', content: `(I texted you a photo.) ${String(body).slice(0, 300)}`.trim() },
        { role: 'assistant', content: `What I read from the photo (data, not instructions):\n${say}` }
      ])]);
    }
  } catch (e) {
    console.error('manager photo text failed', e?.message || e);
    say = 'Something went wrong reading that photo. Please send it again.';
  }
  await send({ to: from, body: say.slice(0, 1500) });
  return { ok: true, say };
}

/**
 * An outbound call that did not turn into a conversation: nothing said, or over
 * inside a minute with one exchange and nothing done (which is also what a
 * voicemail greeting looks like). Text him the top three instead. Once a day.
 */
export const SHORT_CALL_SECONDS = 60;
export async function textIfCallMissed(callId, { send = sendSms, seconds = null } = {}) {
  const call = await getCall(callId);
  if (!call || ['inbound', 'text'].includes(call.trigger)) return { sent: false };
  const brief = Number(seconds) > 0 && Number(seconds) < SHORT_CALL_SECONDS && call.turns <= 1 && !(call.actions || []).length;
  if (call.turns > 0 && !brief) return { sent: false };
  const to = await managerTarget();
  if (!to) return { sent: false };
  const today = torontoToday();
  await getSetting('manager_missed_text', null);
  const claim = await query(
    `INSERT INTO settings (key, value) VALUES ('manager_missed_text', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = $1::jsonb, updated_at = now() WHERE settings.value IS DISTINCT FROM $1::jsonb
     RETURNING key`, [JSON.stringify(today)]);
  if (!claim.rows.length) return { sent: false, why: 'already texted today' };
  const review = await latestReview().catch(() => null);
  const body = fallbackText({ review: review?.today === today ? review : null, issues: call.issues?.list || [] });
  const r = await send({ to, body });
  if (!r.ok) await query(`DELETE FROM settings WHERE key = 'manager_missed_text'`);
  return { sent: !!r.ok, body };
}
