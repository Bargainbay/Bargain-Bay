// Email watcher: scans the intake inbox (accounting@) for vendor purchase invoices
// with PDF/image attachments, reads each with the AI extractor, and stages the
// units in the review queue (NOT straight to the tracker). Pings the owner on
// Telegram so they can review + approve. Idempotent via the email message id.
import { gmailConfigured, listAttachmentEmails, getAttachment } from './gmail';
import { extractPurchaseInvoice } from './purchase-intake';
import { alreadyQueued, enqueue } from './intake-queue';
import { sendMessage as tgSend } from './telegram';

const INTAKE_INBOX = () => process.env.INTAKE_INBOX || 'accounting@bargainbay.ca';

async function notify(text) {
  const target = process.env.SARAH_TELEGRAM_MGMT_GROUP ||
    (process.env.SARAH_TELEGRAM_ADMINS || '').split(',').map((s) => s.trim()).filter(Boolean)[0];
  if (!target || !process.env.TELEGRAM_BOT_TOKEN) return;
  try { await tgSend(target, text); } catch (e) { console.error('intake notify failed', e.message); }
}

// This runs inside the nightly pass AHEAD of the stock sync, on a 60s function.
// It stops starting new emails after this long; the rest wait for the next run.
const BUDGET_MS = 20000;

// A file the extractor read and found nothing in will read the same way tomorrow.
const unreadable = (e) => /could not read line items/i.test(e?.message || '');

export async function watchInvoiceInbox({ max = 15, budgetMs = BUDGET_MS } = {}) {
  if (!gmailConfigured()) return { ok: false, reason: 'gmail not configured' };
  const inbox = INTAKE_INBOX();

  let emails = [];
  try {
    ({ emails } = await listAttachmentEmails(inbox, { max }));
  } catch (e) {
    console.error('intake-watch list failed', e.message);
    return { ok: false, reason: e.message };
  }

  const deadline = Date.now() + budgetMs;
  let queued = 0, units = 0, skipped = 0, deferred = 0;
  for (const em of emails) {
    if (Date.now() > deadline) { deferred++; continue; }
    if (await alreadyQueued(em.id)) { skipped++; continue; }
    // Read EVERY attachment — vendors send multiple invoices per email, or a
    // packing slip first and the invoice second. The email is marked processed
    // by its message id, so anything skipped here would be lost forever.
    const items = [];
    let vendor = null, invoice = null, truncated = false, failed = 0, unread = 0;
    for (const att of em.attachments) {
      try {
        const { base64 } = await getAttachment(inbox, em.id, att.attachmentId);
        const ex = await extractPurchaseInvoice({ base64, mediaType: att.mimeType });
        if (ex.items.length) {
          items.push(...ex.items);
          vendor = vendor || ex.vendor;
          invoice = invoice || ex.invoiceNumber;
          truncated = truncated || !!ex.truncated;
        }
      } catch (e) {
        if (unreadable(e)) unread++; else failed++;
        console.error('intake-watch extract failed for', em.id, att.filename || att.attachmentId, e.message);
      }
    }
    if (!items.length) {
      // If an attachment errored, leave the email unqueued so the next run
      // retries it; only mark it processed when it genuinely has no line items.
      if (!failed) {
        await enqueue({ source: 'email', emailMsgId: em.id, sender: em.from, subject: em.subject, items: [], status: 'rejected', note: unread ? 'attachment could not be read - check by hand if this was an invoice' : 'no product line items found' });
        if (unread) await notify(`📦 Could not read an attachment on "${em.subject}" from ${em.from}. If it is a supplier invoice, upload it by hand.`);
      }
      continue;
    }
    const warn = truncated ? ' ⚠ One file was too long to read fully — only its first items were captured; check the list against the invoice.' : '';
    await enqueue({
      source: 'email', emailMsgId: em.id, vendor, invoice, sender: em.from, subject: em.subject, items,
      note: truncated ? 'truncated read — long invoice, verify items against the PDF' : null
    });
    queued++; units += items.length;
    await notify(`📦 New purchase invoice read: ${items.length} unit(s)${vendor ? ` from ${vendor}` : ''}${invoice ? ` (inv ${invoice})` : ''}. Review & add to the tracker in Operations → "Items waiting to be added".${warn}`);
  }
  return { ok: true, queued, units, skipped, deferred, scanned: emails.length };
}
