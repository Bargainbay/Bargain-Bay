// A shopper who REPLIES to the cart offer asking to opt out is unsubscribed, the same as if they
// had pressed the link. Replies land in the sales mailbox. Only addresses we have sent an offer to
// are acted on, and only on what they typed (our own quoted email says "Unsubscribe").
import { hasDb, query } from './db';
import { listSubjects, readEmail } from './gmail';
import { withdrawConsent } from './consent';
import { ensureCartOfferSchema } from './cart-offer';
import { SALES_EMAIL } from './constants';

const ASKS = /\b(opt(ing)?[\s-]?(me[\s-]?)?out|un-?subscribe|remove me|take me off|stop (e-?mail|send|contact)\w*|no more e-?mails?|do not (e-?mail|contact)|don['’]?t (e-?mail|contact))/i;

/** What the person typed, without the quoted email under it. */
export function ownWords(body) {
  const out = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*(On .{0,200}(wrote:)?$|-{2,}\s*(Original|Forwarded)|From:\s|_{8,}|Sent from my )/i.test(line)) break;
    out.push(line);
  }
  return out.join('\n').trim();
}

export function asksToOptOut(subject, body) {
  if (/^\s*unsubscribe\s*$/i.test(String(subject || ''))) return true; // the mail app's own unsubscribe button
  const said = ownWords(body);
  return ASKS.test(said) || /^\s*stop[\s.!]*$/i.test(said);
}

const addressOf = (from) => String(/<([^>]+)>/.exec(from || '')?.[1] || from || '').trim().toLowerCase();

export async function processOptOutReplies({ inbox = SALES_EMAIL, list = listSubjects, read = readEmail } = {}) {
  const out = { checked: 0, optedOut: [], error: null };
  if (!hasDb()) return out;
  await ensureCartOfferSchema();
  const { rows } = await query('SELECT DISTINCT email FROM cart_offers WHERE sent_at IS NOT NULL');
  if (!rows.length) return out;
  const ours = new Set(rows.map((r) => r.email));
  try {
    const { emails } = await list(inbox, { query: 'newer_than:14d -in:sent {subject:cart subject:unsubscribe}', max: 200 });
    for (const m of emails) {
      const email = addressOf(m.from);
      if (!ours.has(email)) continue;
      out.checked++;
      const { rows: seen } = await query(
        `SELECT 1 FROM consent_events WHERE identity = $1 AND evidence LIKE $2 LIMIT 1`, [email, `%[mail ${m.id}]%`]
      ).catch(() => ({ rows: [] }));
      if (seen.length) continue;
      const full = await read(inbox, m.id);
      if (!asksToOptOut(full.subject, full.body)) continue;
      await withdrawConsent({
        channel: 'email', email, source: 'email_reply',
        evidence: `Replied: "${ownWords(full.body).slice(0, 200) || full.subject}" [mail ${m.id}]`
      });
      out.optedOut.push(email);
    }
  } catch (e) {
    console.error('could not read opt-out replies', e.message);
    out.error = e.message;
  }
  return out;
}
