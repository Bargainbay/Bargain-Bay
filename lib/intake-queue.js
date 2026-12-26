// Review queue for AI-extracted purchase invoices. The email watcher stages each
// invoice's units here; the owner reviews them on Operations before they're written
// into the master tracker. Self-provisioning, no migration.
import { hasDb, query } from './db';
import { addIntakeLines, lotForInvoice } from './intake';
import { matchInvoiceLines, requestFills } from './stock-reconcile';
import { pushManifestToRsOps } from './rsops-push';

let ensured = null;
async function ensure() {
  if (!hasDb()) return;
  if (ensured) return ensured;
  ensured = query(`
    CREATE TABLE IF NOT EXISTS intake_queue (
      id serial PRIMARY KEY,
      source text,                 -- 'email' | 'upload'
      email_msg_id text,           -- gmail message id (idempotency key for email)
      vendor text, invoice text, sender text, subject text,
      items jsonb NOT NULL DEFAULT '[]',
      status text NOT NULL DEFAULT 'pending',  -- pending | committed | rejected
      added_skus jsonb,
      note text,
      created_at timestamptz DEFAULT now(),
      reviewed_at timestamptz
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_intake_queue_msg ON intake_queue (email_msg_id) WHERE email_msg_id IS NOT NULL;
  `).catch((e) => { ensured = null; throw e; });
  return ensured;
}

// True if this email was already staged (any status) — so the watcher skips it.
export async function alreadyQueued(emailMsgId) {
  if (!hasDb() || !emailMsgId) return false;
  await ensure();
  const { rows } = await query('SELECT 1 FROM intake_queue WHERE email_msg_id = $1 LIMIT 1', [String(emailMsgId)]);
  return rows.length > 0;
}

export async function enqueue({ source = 'email', emailMsgId = null, vendor, invoice, sender, subject, items, status = 'pending', note = null }) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensure();
  const { rows } = await query(
    `INSERT INTO intake_queue (source, email_msg_id, vendor, invoice, sender, subject, items, status, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (email_msg_id) WHERE email_msg_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [source, emailMsgId ? String(emailMsgId) : null, vendor || null, invoice || null, sender || null, subject || null,
     JSON.stringify(items || []), status, note]
  );
  return rows[0]?.id || null;
}

export async function listPendingIntake() {
  if (!hasDb()) return [];
  await ensure();
  const { rows } = await query("SELECT * FROM intake_queue WHERE status = 'pending' ORDER BY created_at DESC LIMIT 50");
  return rows.map((r) => ({
    id: r.id, source: r.source, vendor: r.vendor, invoice: r.invoice, sender: r.sender,
    subject: r.subject, items: r.items || [], note: r.note,
    createdAt: r.created_at ? r.created_at.toISOString() : null
  }));
}

export async function pendingIntakeCount() {
  if (!hasDb()) return 0;
  await ensure();
  const { rows } = await query("SELECT COUNT(*)::int AS c FROM intake_queue WHERE status = 'pending'");
  return rows[0]?.c || 0;
}

// Approve a queued batch → write its (possibly edited) units into the master tracker.
export async function commitIntake(id, { vendor, invoice, items } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensure();
  const { rows } = await query("SELECT * FROM intake_queue WHERE id = $1 AND status = 'pending'", [id]);
  if (!rows.length) throw new Error('That intake is no longer pending.');
  const q = rows[0];
  let list = Array.isArray(items) ? items : (q.items || []);
  // One batched tracker write for the whole invoice; on failure the batch stays
  // 'pending' so the owner can retry, rather than half-committing line by line.
  const inv = invoice || q.invoice || null;
  const vend = vendor || q.vendor || null;
  // Units RS Ops booked in before this invoice arrived are already on the tracker
  // waiting for it. Each match is filed for an admin to approve on Stock gaps
  // (requestFills) rather than written here, and comes off its line's quantity;
  // what's left is added as new. A lookup that fails adds every line as new.
  let pending = [];
  try {
    const matches = await matchInvoiceLines(list, { invoice: inv || '' });
    if (matches.length) {
      const f = await requestFills(
        matches.map((m) => ({ line: list[m.line], skus: m.units.map((u) => u.sku) })),
        { vendor: vend, invoice: inv, lot: inv ? lotForInvoice(inv).lot : undefined, by: 'intake queue' }
      );
      pending = f.requested;
      const per = new Map(matches.map((m) => [m.line, m.units.filter((u) => pending.includes(u.sku)).length]));
      list = list
        .map((it, i) => ({ ...it, qty: Math.max(1, Math.round(Number(it.qty) || 1)) - (per.get(i) || 0) }))
        .filter((it) => it.qty > 0);
    }
  } catch (e) {
    console.error('intake queue: matching booked-in units failed', e?.message || e);
  }
  const r = list.length ? await addIntakeLines(list, { vendor: vend, invoice: inv }) : { created: [], count: 0 };
  await query("UPDATE intake_queue SET status = 'committed', added_skus = $2, reviewed_at = now() WHERE id = $1", [id, JSON.stringify(r.created)]);
  // Same hand-off the upload path makes: the refurb floor sees what this invoice
  // bought. After the tracker write, and it never fails the commit (pushManifestToRsOps
  // never throws). Only the NEW units: matched ones are already in RS Ops.
  const manifest = r.units?.length
    ? await pushManifestToRsOps({ lot: r.lot, vendor: vend, invoice: inv, units: r.units })
    : { ok: true, createdCount: 0, lot: null };
  return {
    addedSkus: r.created, pendingSkus: pending, count: r.count, failed: [],
    rsops: manifest.ok
      ? { seeded: manifest.createdCount ?? 0, lot: manifest.lot }
      : { seeded: 0, error: manifest.error || manifest.skipped || null }
  };
}

export async function rejectIntakeQueue(id) {
  if (!hasDb()) throw new Error('Database not configured.');
  await ensure();
  await query("UPDATE intake_queue SET status = 'rejected', reviewed_at = now() WHERE id = $1 AND status = 'pending'", [id]);
  return { ok: true };
}
