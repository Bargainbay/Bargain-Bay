// Who an e-transfer went to, read from Interac's own confirmation email.
//
// WHY THIS EXISTS. The bank feed (Plaid) carries NO recipient on a TD e-transfer:
// the line is `SEND E-TFR *nMU EXP`, a reference code and the memo the sender
// typed. The recipient's name is not in the feed at all. It IS in the confirmation
// Interac emails the sender, and that email carries the exact amount:
//   "Interac e-Transfer: Your $1,356.00 transfer to OURR HOME & APPLIANCES has been
//    successfully deposited."
// So an e-transfer line can be named by finding the email with the same amount,
// close in date. Those emails go to the owner's own Gmail, which is forwarded to a
// mailbox this app can read (INTERAC_INBOX, default Service@rssolutions.ca).
//
// THE RULE THAT MATTERS: IT NEVER GUESSES. Many transfers are the same round
// amount ($500, a dozen times in a month, to different people). A line is named
// only when exactly one email could be it AND exactly one line could be that email.
// An ambiguous pair is left for a person: a wrong name on a supplier payment is
// worse than a blank one. A name a person typed is never overwritten.
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { sendEmail } from './email';
import { SERVICE_EMAIL } from './constants';
import { gmailConfigured, listSubjects } from './gmail';
import { ensureFinanceSchema } from './finance';

const INBOX = () => process.env.INTERAC_INBOX || SERVICE_EMAIL;
// Back to the books' first month: lines from August sat unnamed because only 60 days were read.
export const LOOK_BACK_DAYS = 150;
export const interacQuery = (days = 60) => `from:payments.interac.ca (subject:"has been successfully deposited" OR subject:"has accepted your transfer") newer_than:${days}d`;
export const INTERAC_QUERY = interacQuery();
export const INTERAC_IN_QUERY = 'from:payments.interac.ca subject:"you\'ve received" subject:"deposited" newer_than:60d';

// ---- pure ----------------------------------------------------------------------

/** "Interac e-Transfer: Your $1,356.00 transfer to NAME has been successfully deposited." */
export function parseInteracSent({ subject, date, internalDate } = {}) {
  // Two wordings: "Your $X transfer to NAME has been successfully deposited" (autodeposit), and
  // "NAME has accepted your transfer of $X" (the recipient accepted it by hand; NAME is the contact name as typed).
  let m = /your\s+\$\s*([\d,]+(?:\.\d{1,2})?)\s+transfer\s+to\s+(.+?)\s+has\s+been\s+successfully\s+deposited/i.exec(String(subject || ''));
  let amt, nm;
  if (m) { amt = m[1]; nm = m[2]; } else {
    m = /^(?:\s*interac\s+e-?transfer:\s*)?(.+?)\s+has\s+accepted\s+your\s+transfer\s+of\s+\$\s*([\d,]+(?:\.\d{1,2})?)/i.exec(String(subject || ''));
    if (!m) return null;
    amt = m[2]; nm = m[1];
  }
  const amountCents = Math.round(Number(amt.replace(/,/g, '')) * 100);
  const name = nm.replace(/\s+/g, ' ').trim();
  if (!(amountCents > 0) || !name) return null;
  const t = internalDate || Date.parse(date || '');
  return { amountCents, name: name.slice(0, 120), at: Number.isFinite(t) ? t : null };
}

/** "Interac e-Transfer: You've received $600.00 from JOAN GRANT and it has been automatically deposited." */
export function parseInteracReceived({ subject, date, internalDate } = {}) {
  const m = /you['\u2019]?ve\s+received\s+\$\s*([\d,]+(?:\.\d{1,2})?)\s+from\s+(.+?)\s+and\s+it\s+has\s+been\s+(?:automatically\s+)?deposited/i.exec(String(subject || ''));
  if (!m) return null;
  const amountCents = Math.round(Number(m[1].replace(/,/g, '')) * 100);
  const name = m[2].replace(/\s+/g, ' ').trim();
  if (!(amountCents > 0) || !name) return null;
  const t = internalDate || Date.parse(date || '');
  return { amountCents, name: name.slice(0, 120), at: Number.isFinite(t) ? t : null };
}

/** A bank line that is an e-transfer SENT (the only kind this can name). */
export function looksLikeSentTransfer(desc) {
  const t = String(desc || '');
  return /e-?\s?(tfr|transfer)/i.test(t) && !/receiv|deposit/i.test(t);
}

const DAY = 86400e3;

/** Where matchTransfers will not guess: every name whose email has this amount and a date that fits. */
export function candidateNames(emails, lines, { before = 1.5, after = 8 } = {}) {
  const out = {};
  for (const l of lines) {
    const t = Date.parse(`${l.date}T12:00:00Z`);
    const names = [...new Set(emails.filter((e) => e.amountCents === l.grossCents && e.at != null
      && e.at >= t - before * DAY && e.at <= t + after * DAY).map((e) => e.name))];
    if (names.length) out[l.id] = names.slice(0, 6);
  }
  return out;
}
/**
 * emails: [{ id, amountCents, name, at }]; lines: [{ id, grossCents, date (YYYY-MM-DD) }].
 * Returns [{ lineId, emailId, name }] for the UNAMBIGUOUS pairs only.
 * The money leaves the account when the transfer is SENT; the "deposited" email
 * follows when it is accepted, so the email is the same day or later: a line
 * pairs with an email dated from a day before the line to a week after it.
 */
export function matchTransfers(emails, lines, { before = 1.5, after = 8 } = {}) {
  const cands = new Map(); // lineId -> [email]
  const byEmail = new Map(); // emailId -> [lineId]
  for (const l of lines) {
    const t = Date.parse(`${l.date}T12:00:00Z`);
    const list = emails.filter((e) => e.amountCents === l.grossCents && e.at != null
      && e.at >= t - before * DAY && e.at <= t + after * DAY);
    cands.set(l.id, list);
    for (const e of list) byEmail.set(e.id, [...(byEmail.get(e.id) || []), l.id]);
  }
  const out = [];
  for (const l of lines) {
    const list = cands.get(l.id) || [];
    if (list.length !== 1) continue;                 // none, or several emails could be it
    if ((byEmail.get(list[0].id) || []).length !== 1) continue; // several lines could be that email
    out.push({ lineId: l.id, emailId: list[0].id, name: list[0].name });
  }
  return out;
}

// ---- the job -------------------------------------------------------------------

const USED_KEY = 'interac_used_emails';
const ALERT_KEY = 'interac_alert';

async function alert(subject, body) {
  try {
    const last = await getSetting(ALERT_KEY, null);
    if (last && last.body === body && Date.now() - new Date(last.at).getTime() < 24 * 3600e3) return;
    await setSetting(ALERT_KEY, { body, at: new Date().toISOString() });
    await sendEmail({ to: SERVICE_EMAIL, subject: `[Books] ${subject}`,
      html: `<p><b>Naming e-transfers from Interac emails needs a look.</b></p><p>${body}</p>
        <p style="color:#777;font-size:12px">Not repeated for 24 hours unless the problem changes.</p>` });
  } catch (e) { console.error('interac alert failed', e?.message || e); }
}

/**
 * Name the e-transfer lines in the ledger from Interac's confirmation emails.
 * `emailsFn` is injectable so the matching can be tested without a mailbox.
 */
export async function nameTransfersFromEmail({ dryRun = false, emailsFn = null, emailsInFn = null, days = 60 } = {}) {
  const span = Math.min(Math.max(Math.round(Number(days)) || 60, 7), 365);
  if (!hasDb()) return { ok: false, reason: 'no database' };
  let raw;
  if (emailsFn) raw = await emailsFn();
  else {
    if (!gmailConfigured()) {
      const reason = 'Gmail is not configured (GOOGLE_CREDENTIALS / SARAH_EMAIL_INBOXES).';
      if (!dryRun) await alert('Interac names: Gmail is not configured', reason);
      return { ok: false, reason };
    }
    try { raw = (await listSubjects(INBOX(), { query: interacQuery(span), max: span > 60 ? 1500 : 300 })).emails; }
    catch (e) {
      const reason = `could not read ${INBOX()}: ${e?.message || e}. The mailbox has to be connected (SARAH_EMAIL_INBOXES or GMAIL_EXTRA_INBOXES) and covered by domain-wide delegation.`;
      if (!dryRun) await alert(`Interac names: cannot read ${INBOX()}`, reason);
      return { ok: false, reason };
    }
  }
  const emails = raw.map((e) => ({ id: e.id, ...parseInteracSent(e) })).filter((e) => e.amountCents);

  await ensureFinanceSchema();
  const used = new Set(await getSetting(USED_KEY, []).catch(() => []));
  const free = emails.filter((e) => !used.has(e.id));

  // Sent e-transfers with nobody named yet, recent enough that an email could exist.
  const { rows } = await query(
    `SELECT id, incurred_on, amount, tax, bank_desc, vendor FROM expenses
      WHERE source = 'plaid' AND payee_override IS NULL AND payee IS NULL
        AND incurred_on >= (now() - interval '${span + 15} days')::date`
  );
  const expenseLines = rows
    .filter((r) => looksLikeSentTransfer(r.bank_desc || r.vendor))
    .map((r) => ({
      id: `e${r.id}`, kind: 'expense', rid: r.id,
      date: new Date(r.incurred_on).toISOString().slice(0, 10),
      grossCents: Math.round((Number(r.amount) + (r.tax == null ? 0 : Number(r.tax))) * 100)
    }));
  // Sent transfers nobody has sorted yet live in bank_activity (the bank calls them transfers, not costs). They were never
  // named, so the Live list said "Not known" for exactly the lines that most needed a name.
  let activityLines = [];
  try {
    const { ensureBankActivitySchema } = await import('./bank-activity');
    await ensureBankActivitySchema();
    const { rows: act } = await query(
      `SELECT id, activity_date, amount, description, name FROM bank_activity
        WHERE amount < 0 AND who_override IS NULL AND pending = false AND activity_date >= (now() - interval '${span + 15} days')::date`);
    activityLines = act.filter((r) => looksLikeSentTransfer(r.description || r.name)).map((r) => ({
      id: `a${r.id}`, kind: 'activity', rid: r.id,
      date: new Date(r.activity_date).toISOString().slice(0, 10), grossCents: Math.round(-Number(r.amount) * 100)
    }));
  } catch (e) { console.error('activity naming read failed', e?.message || e); }
  const lines = [...expenseLines, ...activityLines];

  const pairs = matchTransfers(free, lines);
  const named = [];
  if (!dryRun) {
    for (const p of pairs) {
      const e = free.find((x) => x.id === p.emailId);
      const when = e?.at ? new Date(e.at).toISOString().slice(0, 10) : '';
      const ln = lines.find((x) => x.id === p.lineId);
      const note = `Recipient from Interac's confirmation email${when ? ` (${when})` : ''}`;
      const r = ln.kind === 'activity'
        ? await query(`UPDATE bank_activity SET who_override = $2, note = COALESCE(note, $3) WHERE id = $1 AND who_override IS NULL`, [ln.rid, p.name, note])
        : await query(`UPDATE expenses SET payee_override = $2, vendor = $2, user_note = COALESCE(user_note, $3) WHERE id = $1 AND payee_override IS NULL`, [ln.rid, p.name, note]);
      if (r.rowCount) { named.push({ id: p.lineId, name: p.name }); used.add(p.emailId); }
    }
    if (named.length) await setSetting(USED_KEY, [...used].slice(-3000));
  } else {
    for (const p of pairs) named.push({ id: p.lineId, name: p.name, dryRun: true });
  }
  // INCOMING: who an e-transfer came FROM. The bank line says "E-TRANSFER ***hCA" and no name; Interac's
  // "you've received $X from NAME" email has it. The email lands when the money does, so it is the same day or a
  // little before the line posts.
  let namedIn = [];
  try {
    const rawIn = emailsInFn ? await emailsInFn() : emailsFn ? [] : (await listSubjects(INBOX(), { query: INTERAC_IN_QUERY, max: 300 })).emails;
    const emailsIn = rawIn.map((e) => ({ id: e.id, ...parseInteracReceived(e) })).filter((e) => e.amountCents && !used.has(e.id));
    const { ensureBankActivitySchema } = await import('./bank-activity');
    await ensureBankActivitySchema();
    const { rows: inRows } = await query(
      `SELECT id, activity_date, amount, ext_id FROM bank_activity
        WHERE amount > 0 AND who_override IS NULL AND pending = false AND activity_date >= (now() - interval '75 days')::date`);
    const inLines = inRows.map((r) => ({ id: r.id, extId: r.ext_id, date: new Date(r.activity_date).toISOString().slice(0, 10), grossCents: Math.round(Number(r.amount) * 100) }));
    for (const p of matchTransfers(emailsIn, inLines, { before: 3, after: 1.5 })) {
      namedIn.push({ id: p.lineId, name: p.name, incoming: true, emailId: p.emailId, extId: inLines.find((l) => l.id === p.lineId)?.extId });
    }
    if (!dryRun) {
      for (const p of namedIn) {
        const r = await query(`UPDATE bank_activity SET who_override = $2, note = COALESCE(note, $3) WHERE id = $1 AND who_override IS NULL`,
          [p.id, p.name, `Sender from Interac's email`]);
        if (r.rowCount) {
          await query(`UPDATE bank_deposits SET sender = $2 WHERE ext_id = $1`, [p.extId, p.name]).catch(() => {});
          used.add(p.emailId);
        }
      }
      if (namedIn.length) await setSetting(USED_KEY, [...used].slice(-3000));
    }
  } catch (e) { console.error('incoming interac naming failed', e?.message || e); }

  return {
    ok: true, inbox: emailsFn ? null : INBOX(),
    emails: emails.length, lines: lines.length, named: [...named, ...namedIn.map((n) => ({ id: n.id, name: n.name, incoming: true }))],
    namedIn: namedIn.length,
    // Lines still blank, so the screen can say "N need a person".
    left: lines.length - pairs.length
  };
}

/** For the sorting screen: unnamed sent transfers still waiting, with who they COULD have gone to. Read only. */
export async function possibleRecipients({ emailsFn = null } = {}) {
  if (!hasDb() || (!emailsFn && !gmailConfigured())) return {};
  const raw = emailsFn ? await emailsFn() : (await listSubjects(INBOX(), { query: interacQuery(LOOK_BACK_DAYS), max: 1500 })).emails;
  const used = new Set(await getSetting(USED_KEY, []).catch(() => []));
  const emails = raw.map((e) => ({ id: e.id, ...parseInteracSent(e) })).filter((e) => e.amountCents && !used.has(e.id));
  const { ensureBankActivitySchema } = await import('./bank-activity');
  await ensureBankActivitySchema();
  const { rows } = await query(
    `SELECT id, to_char(activity_date,'YYYY-MM-DD') AS day, amount, description, name FROM bank_activity
      WHERE amount < 0 AND who_override IS NULL AND pending = false`);
  return candidateNames(emails, rows.filter((r) => looksLikeSentTransfer(r.description || r.name))
    .map((r) => ({ id: `b${r.id}`, date: r.day, grossCents: Math.round(-Number(r.amount) * 100) })));
}
