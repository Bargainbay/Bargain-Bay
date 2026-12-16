import { query, hasDb } from './db';
import { getInvoiceByNumber } from './invoices';
import { signoffStatements, signoffFingerprint } from './signoff-rules';

export const canSign = (inv) => !!inv && inv.brand !== 'rs_solutions' && !['void', 'refunded'].includes(inv.status);

// The newest signature, with `stale` set when the invoice changed afterwards.
// Degrades to "not signed": an invoice page must load without the table.
export async function signoffFor(invoice) {
  if (!hasDb() || !invoice?.id) return null;
  const r = await query('SELECT * FROM invoice_signoffs WHERE invoice_id = $1 ORDER BY id DESC LIMIT 1', [invoice.id]).catch(() => null);
  const row = r?.rows[0];
  return row ? { ...row, stale: row.fingerprint !== signoffFingerprint(invoice) } : null;
}

export async function signedInvoiceIds(ids) {
  if (!hasDb() || !ids.length) return new Map();
  const r = await query(
    `SELECT DISTINCT ON (invoice_id) invoice_id, signed_name FROM invoice_signoffs
      WHERE invoice_id = ANY($1::int[]) ORDER BY invoice_id, id DESC`, [ids]).catch(() => null);
  return new Map((r?.rows || []).map((x) => [x.invoice_id, x.signed_name]));
}

export async function recordSignoff({ number, name, signature, ticks, fingerprint }, session) {
  const invoice = await getInvoiceByNumber(String(number || ''));
  if (!canSign(invoice)) throw new Error('This invoice cannot be signed.');
  if (fingerprint !== signoffFingerprint(invoice)) throw new Error('The invoice changed. Reload and read it again.');
  const statements = signoffStatements(invoice);
  const ticked = new Set(Array.isArray(ticks) ? ticks : []);
  if (statements.some((s) => !ticked.has(s.key))) throw new Error('Every box must be ticked.');
  const who = String(name || '').trim().slice(0, 120);
  if (who.length < 2) throw new Error('Type your full name.');
  const sig = String(signature || '');
  if (!sig.startsWith('data:image/png;base64,') || sig.length < 1000 || sig.length > 400000) throw new Error('Please sign in the box.');
  const { rows } = await query(
    `INSERT INTO invoice_signoffs (invoice_id, invoice_number, signed_name, signature, statements, fingerprint, staff_email, staff_name)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING id, signed_at`,
    [invoice.id, invoice.number, who, sig, JSON.stringify(statements), fingerprint, session?.email || null, session?.name || null]);
  return rows[0];
}
