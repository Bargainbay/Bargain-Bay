// Errands for the computer: whatever the Manager has no tool for (ad accounts, Merchant Center,
// Business Suite, the website's code and settings) goes to a Claude run on the owner's Mac,
// which works in his signed-in browser.
//
// THE QUEUE IS THE OFFICE MAILBOX'S SENT FOLDER, on purpose: only the mailbox itself (and this
// site, through its delegation) can put a message there, so nobody can mail an errand in. No new
// key or table. The computer answers the same way, with "Errand result #<id>: done|failed|needs you".
import { SERVICE_EMAIL } from './constants';

const inboxName = () => process.env.MARKETING_REPORT_INBOX || SERVICE_EMAIL;
export const ERRAND = /^Manager errand #(\w+)/;
export const RESULT = /^Errand result #(\w+): (.+)/;

export async function sendErrand(instruction, { mail = null, now = new Date() } = {}) {
  const what = String(instruction || '').trim().slice(0, 2000);
  if (what.length < 8) return { error: 'Say what the computer should do.' };
  const m = mail || await import('./gmail');
  const id = now.getTime().toString(36);
  const title = what.replace(/\s+/g, ' ').replace(/[^\x20-\x7e]/g, '').slice(0, 60);
  await m.sendEmail(inboxName(), { to: inboxName(), subject: `Manager errand #${id} ${title}`, body: what });
  return { ok: true, id };
}

export async function listErrands({ mail = null } = {}) {
  const m = mail || await import('./gmail');
  const inbox = inboxName();
  const { emails } = await m.listSubjects(inbox, { query: 'in:sent {subject:"Manager errand" subject:"Errand result"} newer_than:7d', max: 100 });
  const results = new Map();
  for (const e of emails) { const r = e.subject.match(RESULT); if (r && !results.has(r[1])) results.set(r[1], { status: r[2], email: e.id }); }
  const out = [];
  for (const e of emails) {
    const q = e.subject.match(ERRAND);
    if (!q) continue;
    const r = results.get(q[1]);
    const detail = r && out.length < 5 ? String((await m.readEmail(inbox, r.email)).body || '').slice(0, 600) : undefined;
    out.push({ id: q[1], errand: e.subject.replace(ERRAND, '').trim(), status: r ? r.status : 'waiting for the computer', result: detail });
    if (out.length >= 10) break;
  }
  return out;
}
