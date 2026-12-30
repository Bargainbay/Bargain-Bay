// ONE DOOR INTO THE CRM. Every source (automatic or pasted by a person) calls captureLead.
//
// Rules that must hold (test/crm-hub.test.mjs):
//   · NOTHING IS LOST AND NOTHING IS DOUBLED. external_key makes a second delivery of the same event free.
//   · A REPEAT ENQUIRY IS NOT A DUPLICATE ERROR. It is written on the lead the person already has, marks them
//     as waiting on us, and reopens a lost one (never junk or a wrong number).
//   · A PERSON IS MATCHED ON PHONE, EMAIL OR ACCOUNT ID, never on a name.
//   · "NOT A LEAD" IS REMEMBERED, so a supplier's number does not come back tomorrow.
//   · IT SENDS NOTHING. No email or text leaves because a lead arrived here.
import crypto from 'node:crypto';
import { hasDb, query, withTransaction } from './db';
import { phoneKey, supplierKey } from './constants';
import { normalizeLeadFields } from './lead-rules';
import { CHANNELS, wantedFrom } from './crm-rules';

const norm = (e) => String(e || '').trim().toLowerCase();
const cut = (v, n) => { const s = String(v == null ? '' : v).trim().slice(0, n); return s || null; };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const hashKey = (...parts) => crypto.createHash('sha256').update(parts.map((p) => String(p ?? '')).join('\u0001')).digest('hex').slice(0, 32);

export const LIVE_DAYS = 14;

let _schema = null;
// The same statements as db/migrations/0155_crm_hub.sql, run on first use so nothing waits on the migrate button.
// (Inline: migration files are only deployed with the migrate route.)
export function ensureCrmHubSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
CREATE TABLE IF NOT EXISTS lead_inbox (
  id           serial PRIMARY KEY,
  external_key text NOT NULL,
  channel      text NOT NULL,
  outcome      text NOT NULL DEFAULT 'claimed',
  lead_id      integer,
  name         text,
  phone_key    text,
  email        text,
  handle       text,
  message      text,
  by_email     text,
  received_at  timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_lead_inbox_key   ON lead_inbox (external_key);
CREATE INDEX        IF NOT EXISTS idx_lead_inbox_lead  ON lead_inbox (lead_id);
CREATE INDEX        IF NOT EXISTS idx_lead_inbox_phone ON lead_inbox (phone_key);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS handle          text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS inbound_at      timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS inbound_channel text;
CREATE INDEX IF NOT EXISTS idx_leads_handle  ON leads (handle) WHERE handle IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_inbound ON leads (inbound_at DESC);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS wanted text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS wanted_category text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS source_detail text;
`).catch((e) => { _schema = null; console.error('crm schema failed', e.message); });
  }
  return _schema;
}

/** Who an enquiry is from, cleaned. null when there is nothing to tell one person from another. */
function identity(c) {
  // Some records hold an email in the phone box.
  const typed = String(c.phone || '');
  const phone = typed.replace(/\D/g, '').length >= 10 && !typed.includes('@') ? typed : '';
  const email = norm(c.email || (typed.includes('@') ? typed : ''));
  return {
    name: cut(c.name, 120), company: cut(c.company, 160),
    phone: cut(phone, 40), pk: phoneKey(phone) || null,
    email: EMAIL.test(email) ? email : null,
    handle: cut(c.handle, 120)
  };
}

/** The lead this person already has: phone, then email, then account id. */
export async function findLead({ pk, email, handle }, q = query) {
  if (!pk && !email && !handle) return null;
  const { rows } = await q(
    `SELECT id, owner_email, stage, lost_reason, contact_name, company FROM leads
      WHERE ($1::text IS NOT NULL AND phone_key = $1) OR ($2::text IS NOT NULL AND lower(email) = $2)
         OR ($3::text IS NOT NULL AND handle = $3)
      ORDER BY (phone_key IS NOT DISTINCT FROM $1) DESC, (stage IN ('won','lost')), id LIMIT 1`, [pk, email, handle]);
  return rows[0] || null;
}

export async function findCustomerId({ pk, email }, q = query) {
  if (!pk && !email) return null;
  const { rows } = await q(
    `SELECT c.id FROM customers c
      WHERE ($1::text IS NOT NULL AND (c.phone_key = $1 OR EXISTS (SELECT 1 FROM customer_aliases a WHERE a.customer_id = c.id AND a.kind = 'phone' AND a.value = $1)))
         OR ($2::text IS NOT NULL AND (lower(c.email) = $2 OR EXISTS (SELECT 1 FROM customer_aliases a WHERE a.customer_id = c.id AND a.kind = 'email' AND a.value = $2)))
      ORDER BY c.id LIMIT 1`, [pk, email]).catch(() => ({ rows: [] }));
  return rows[0]?.id || null;
}

async function ignored({ pk, email, handle }) {
  if (!pk && !email && !handle) return false;
  const { rows } = await query(
    `SELECT 1 FROM lead_inbox WHERE outcome = 'ignored'
        AND (($1::text IS NOT NULL AND phone_key = $1) OR ($2::text IS NOT NULL AND email = $2) OR ($3::text IS NOT NULL AND handle = $3)) LIMIT 1`,
    [pk, email, handle]);
  return rows.length > 0;
}

/**
 * Take one enquiry in.
 *
 * c: { channel, externalKey, at, name, company, phone, email, handle, message, wanted, wantedCategory,
 *      side, sourceDetail, stage, estValue }
 * opts: { by (who added it; null = automatic), owner (who gets a NEW lead; null = the pool) }
 * -> { outcome: 'created'|'repeat'|'seen'|'ignored'|'empty', leadId? }
 */
export async function captureLead(c, { by = null, owner = null } = {}) {
  if (!hasDb()) return { outcome: 'empty' };
  await ensureCrmHubSchema();
  const channel = CHANNELS[c.channel] ? c.channel : 'import';
  const who = identity(c);
  if (!who.pk && !who.email && !who.handle && !who.name && !who.company) return { outcome: 'empty' };
  const message = cut(c.message, 2000);
  const when = c.at && !Number.isNaN(new Date(c.at).getTime()) && new Date(c.at) <= new Date() ? new Date(c.at).toISOString() : new Date().toISOString();
  const key = c.externalKey || hashKey(channel, who.pk, who.email, who.handle, who.name, message);
  if (await ignored(who)) return { outcome: 'ignored' };

  const meta = CHANNELS[channel];
  // Old history being brought in is on record but is not somebody waiting for an answer today.
  const live = meta.inbound && Date.now() - new Date(when).getTime() < LIVE_DAYS * 86400000;
  const f = normalizeLeadFields({
    side: c.side || 'bb', contactName: who.name, company: who.company, email: who.email, phone: who.phone,
    wanted: c.wanted, wantedCategory: c.wantedCategory || wantedFrom(`${c.wanted || ''} ${message || ''}`),
    sourceDetail: c.sourceDetail, estValue: c.estValue, temperature: meta.inbound ? 'warm' : 'cold',
    source: meta.source, interestTags: c.side === 'rs' ? [] : ['appliance_purchase']
  });

  return withTransaction(async (client) => {
    const q = (sql, p) => client.query(sql, p);
    await q('SELECT pg_advisory_xact_lock(hashtext($1))', [`crm:${who.pk || who.email || who.handle || key}`]);
    const claim = await q(
      `INSERT INTO lead_inbox (external_key, channel, name, phone_key, email, handle, message, by_email, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (external_key) DO NOTHING RETURNING id`,
      [key, channel, who.name || who.company, who.pk, who.email, who.handle, message, norm(by) || null, when]);
    if (!claim.rows.length) return { outcome: 'seen' };
    const inboxId = claim.rows[0].id;
    const done = async (outcome, leadId) => {
      await q('UPDATE lead_inbox SET outcome = $2, lead_id = $3 WHERE id = $1', [inboxId, outcome, leadId]);
      return { outcome, leadId };
    };
    const said = message && message.startsWith(`${meta.label}:`) ? message.slice(meta.label.length + 1).trim() : message;
    const note = `${meta.label}${f.sourceDetail ? ` (${f.sourceDetail})` : ''}${said ? `: ${said}` : ''}`;
    const activity = (leadId) => q(
      `INSERT INTO lead_activities (lead_id, kind, notes, by_email, by_name, occurred_at) VALUES ($1,'inbound',$2,$3,$4,$5)`,
      [leadId, note, norm(by) || null, by ? null : meta.label, when]);

    const lead = await findLead(who, q);
    if (lead) {
      await activity(lead.id);
      // A buyer who writes again is waiting again (closeBought puts it back if it is the same sale).
      const reopen = live && (lead.stage === 'won' || (lead.stage === 'lost' && !['junk', 'wrong_number'].includes(lead.lost_reason)));
      await q(
        `UPDATE leads SET
            contact_name = COALESCE(contact_name, $2), company = COALESCE(company, $3),
            phone = COALESCE(phone, $4), phone_key = COALESCE(phone_key, $5), email = COALESCE(email, $6),
            handle = COALESCE(handle, $7), wanted = COALESCE($8, wanted), wanted_category = COALESCE($9, wanted_category),
            est_value = COALESCE($10, est_value),
            inbound_at = CASE WHEN $11::boolean THEN GREATEST(COALESCE(inbound_at, $12::timestamptz), $12::timestamptz) ELSE inbound_at END,
            inbound_channel = CASE WHEN $11::boolean THEN $13 ELSE inbound_channel END,
            stage = CASE WHEN $14::boolean THEN 'new' ELSE stage END,
            lost_reason = CASE WHEN $14::boolean THEN NULL ELSE lost_reason END,
            updated_at = now()
          WHERE id = $1`,
        [lead.id, f.contactName, f.company, f.phone, who.pk, f.email, who.handle, f.wanted, f.wantedCategory,
         f.estValue, live, when, channel, reopen]);
      return done('repeat', lead.id);
    }

    const customerId = await findCustomerId(who, q);
    const { rows } = await q(
      `INSERT INTO leads (side, company, contact_name, email, phone, phone_key, company_key, source, source_detail,
          interest_tags, temperature, est_value, wanted, wanted_category, stage, owner_email, assigned_at, accepted_at,
          handle, inbound_at, inbound_channel, customer_id, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
          CASE WHEN $16::text IS NOT NULL THEN now() END, CASE WHEN $16::text IS NOT NULL THEN now() END,
          $17,$18,$19,$20,$21,$22)
       RETURNING id`,
      [f.side, f.company, f.contactName, f.email, f.phone, who.pk, supplierKey(f.company), f.source, f.sourceDetail,
       f.interestTags, f.temperature, f.estValue, f.wanted, f.wantedCategory,
       ['new', 'contacted', 'meeting', 'proposal'].includes(c.stage) ? c.stage : 'new', norm(owner) || null,
       who.handle, live ? when : null, channel, customerId, norm(by) || `crm:${channel}`, when]);
    await activity(rows[0].id);
    return done('created', rows[0].id);
  });
}

/** Remember that this person is not a lead, so no source brings them back. */
export async function markNotLead(leadId, by) {
  await ensureCrmHubSchema();
  const { rows } = await query('SELECT id, contact_name, company, phone_key, lower(email) AS email, handle FROM leads WHERE id = $1', [Number(leadId)]);
  const l = rows[0];
  if (!l) return false;
  await query(
    `INSERT INTO lead_inbox (external_key, channel, outcome, lead_id, name, phone_key, email, handle, by_email)
     VALUES ($1,'import','ignored',$2,$3,$4,$5,$6,$7) ON CONFLICT (external_key) DO UPDATE SET outcome = 'ignored'`,
    [`ignore:${l.id}`, l.id, l.contact_name || l.company, l.phone_key, l.email, l.handle, norm(by) || null]);
  await query(`UPDATE leads SET stage = 'lost', lost_reason = 'junk', updated_at = now() WHERE id = $1`, [l.id]);
  return true;
}
