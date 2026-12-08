// "Fill in Barb's serials." Finds SecondShop's serial sheet in a company inbox,
// fills it from RS Ops, mails it to HIM to check, and only after his yes replies
// to the supplier with the very file he checked.
import * as gmail from './gmail';
import { getSetting, setSetting } from './settings';
import { parseBlocks, matchSheet, fillSheet } from './serial-sheet';

const S = (properties = {}) => ({ type: 'object', properties, required: [] });
const KEY = 'serial_sheet_draft';
const SUPPLIER = /[A-Z0-9._%+-]+@secondshop\.(?:ca|com)/i;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const REVIEW = 'CHECK BEFORE SENDING:';

export const TOOLS_N = [
  { name: 'fill_supplier_serials', description: 'When SecondShop (Barb) asks for serial numbers on their loads: finds their spreadsheet in the company inbox, fills serials and condition notes from RS Ops, and emails HIM the filled file to check. Sends nothing to the supplier. Done at once and reported. If it is not found, he has to forward Barb\'s email to the service inbox.', input_schema: S() },
  { name: 'send_supplier_serials', description: 'Reply to the supplier with the filled serial sheet he has checked. ONLY after fill_supplier_serials and when HE says send it. Read back, runs after his yes.', input_schema: S() }
];
export const NAMES_N = new Set(TOOLS_N.map((t) => t.name));
export const readBackN = (name) => (name === 'send_supplier_serials' ? 'email the checked serial sheet back to SecondShop' : name);

async function rsopsUnits() {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) throw new Error('RS Ops is not connected here.');
  const base = (process.env.RSOPS_BASE_URL || 'https://ops.rssolutions.ca').replace(/\/+$/, '');
  const res = await fetch(`${base}/api/intake/serials`, { headers: { 'x-rsops-key': key }, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`RS Ops answered ${res.status}.`);
  return (await res.json()).units || [];
}

// Newest first, across the connected inboxes. Our own review copies never count.
async function findSheet(mail) {
  const found = [];
  const unreadable = [];
  for (const inbox of mail.inboxes()) {
    try {
      const { emails } = await mail.listAttachmentEmails(inbox, {
        query: `filename:xlsx (secondshop OR tinney) newer_than:21d -subject:"${REVIEW}" -in:sent`,
        accept: (type, name) => /\.xlsx$/i.test(name)
      });
      for (const e of emails) found.push({ ...e, inbox });
    } catch { unreadable.push(inbox); }
  }
  found.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
  for (const email of found) {
    for (const att of email.attachments) {
      const file = Buffer.from((await mail.getAttachment(email.inbox, email.id, att.attachmentId)).base64, 'base64');
      let parsed = null;
      try { parsed = parseBlocks(file); } catch { /* some other spreadsheet */ }
      if (parsed) return { email, att, file, parsed };
    }
  }
  return { unreadable };
}

export async function runToolN(name, i = {}, ctx = {}, said, deps = {}) {
  const mail = deps.mail || gmail;
  if (name === 'fill_supplier_serials') {
    const hit = await findSheet(mail);
    if (!hit.parsed) {
      return { error: 'I cannot find a serial sheet from SecondShop in the company inboxes. Barb writes to the Bargain Bay Gmail, which I cannot open: forward that email to the service inbox and ask me again.', ...(hit.unreadable.length ? { couldNotRead: hit.unreadable } : {}) };
    }
    const { email, att, file, parsed } = hit;
    const result = matchSheet(parsed.blocks, await (deps.units || rsopsUnits)());
    const line = `${result.filled} of ${result.total} serials filled`;
    if (ctx.dry) return { ok: true, said: `would fill ${att.filename}: ${line}`, toCheck: result.problems };
    const original = await mail.readEmail(email.inbox, email.id);
    // Only ever back to the supplier: their own From, or the From inside a forward.
    const to = (SUPPLIER.exec(original.from) || SUPPLIER.exec(original.body) || [])[0] || null;
    const filled = fillSheet(file, parsed, result.rows);
    const filename = att.filename.replace(/\.xlsx$/i, ' - FILLED.xlsx');
    await mail.sendEmail(email.inbox, {
      to: email.inbox, subject: `${REVIEW} ${filename}`,
      body: [`${line}. Nothing has been sent to the supplier.`, '', 'To check:', ...result.problems.map((p) => `- ${p}`), '', 'Serials come from what was typed into RS Ops. Say "send it" to the Manager when it is right.'].join('\n'),
      attachments: [{ filename, mimeType: XLSX, data: filled }]
    });
    await setSetting(KEY, JSON.stringify({
      inbox: email.inbox, to, filename, line, at: Date.now(), sentAt: null, file: filled.toString('base64'),
      subject: original.subject, threadId: to && SUPPLIER.test(original.from) ? original.threadId : null, messageId: original.messageId
    }));
    if (said) await said(ctx.callId, ctx.dept, name, `Serial sheet: ${line}, mailed for checking`, {});
    return { ok: true, said: `${line}. The file is in your inbox to check; nothing went to the supplier.`, toCheck: result.problems };
  }
  if (name !== 'send_supplier_serials') return { error: 'Unknown tool.' };
  let draft = null;
  try { draft = JSON.parse(await getSetting(KEY, '') || 'null'); } catch { draft = null; }
  if (!draft) return { error: 'There is no filled serial sheet waiting. Ask me to fill it first.' };
  if (draft.sentAt) return { error: 'That sheet has already been sent.' };
  if (Date.now() - draft.at > 3 * 86400_000) return { error: 'That sheet is more than three days old. Ask me to fill it again.' };
  if (!draft.to) return { error: 'I could not see the supplier address on that email, so send it yourself from the copy in your inbox.' };
  if (ctx.dry) return { ok: true, said: `would send ${draft.filename} to ${draft.to}` };
  await mail.sendEmail(draft.inbox, {
    to: draft.to, subject: `Re: ${draft.subject}`,
    body: 'Hi Barb,\n\nAttached is the sheet with the serials filled in. Any marked "serial to follow" we will send once they are checked.\n\nThanks,\nSai',
    threadId: draft.threadId || undefined, inReplyTo: draft.threadId ? draft.messageId : undefined,
    attachments: [{ filename: draft.filename, mimeType: XLSX, data: Buffer.from(draft.file, 'base64') }]
  });
  await setSetting(KEY, JSON.stringify({ ...draft, sentAt: Date.now() }));
  if (said) await said(ctx.callId, ctx.dept, name, `Serial sheet sent to ${draft.to}`, {});
  return { ok: true, said: `Sent to ${draft.to}.` };
}
