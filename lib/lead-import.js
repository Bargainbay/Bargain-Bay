// Adding people by hand or from a file: PREVIEW first (writes nothing), then COMMIT what was ticked.
import { hasDb } from './db';
import { phoneKey, torontoToday } from './constants';
import { LeadError } from './leads';
import { captureLead, ensureCrmHubSchema, findLead, findCustomerId, hashKey } from './lead-capture';
import { CHANNELS, fromVcf, fromWhatsapp, phonesIn } from './crm-rules';
import { fromSheet } from './lead-sheet';
import { decodeText, readImage, readText, textFromZip } from './lead-read';
import { sniffImage } from './lead-screenshot';

export const COMMIT_MAX = 2000;

/** What a file is, by its bytes and name. -> { candidates, note } */
export async function readFile({ name = '', buf }, { fetchImpl } = {}) {
  if (!buf?.length) throw new LeadError('That file is empty.');
  const image = sniffImage(buf);
  if (image) return { candidates: await readImage(buf, image, { fetchImpl }), note: 'Check every number against the screenshot.' };
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (/\.xlsx$/i.test(name)) {
    const { readXlsx } = await import('./xlsx-lite');
    const { rows } = readXlsx(buf);
    return { candidates: fromSheet(rows.map((r) => r.map((c) => String(c ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n')) };
  }
  if (isZip) return readWhatsapp(textFromZip(buf), { fetchImpl });
  const text = decodeText(buf);
  if (/BEGIN:VCARD/i.test(text)) return { candidates: fromVcf(text), channel: 'contacts' };
  if (/\.(csv|tsv)$/i.test(name)) return { candidates: fromSheet(text) };
  return readPasted(text, { fetchImpl });
}

async function readWhatsapp(text, { fetchImpl } = {}) {
  const candidates = fromWhatsapp(text);
  if (!candidates.length) return { candidates, note: 'No phone numbers or emails in that chat.' };
  // The reader fills in names and what they want; the numbers stay the ones pattern-matched from the chat.
  const read = await readText(candidates.map((c) => c.message).join('\n\n'), { fetchImpl });
  if (read.reader) {
    const by = new Map(read.candidates.filter((c) => c.phone).map((c) => [c.phone, c]));
    for (const c of candidates) {
      const r = by.get(c.phone);
      if (r) { c.name = r.name || c.name; c.wanted = r.wanted; c.wantedCategory = r.wantedCategory || c.wantedCategory; }
    }
  }
  return { candidates, channel: 'whatsapp', note: `${candidates.length} found in the chat.` };
}

export async function readPasted(text, { fetchImpl } = {}) {
  const t = String(text || '');
  if (!t.trim()) throw new LeadError('Paste something first.');
  const wa = fromWhatsapp(t);
  if (wa.length) return readWhatsapp(t, { fetchImpl });
  // A block of columns with a heading row is a spreadsheet, not a conversation.
  const first = t.split(/\r?\n/)[0];
  if (/[\t,]/.test(first) && /\b(name|phone|email|mobile)\b/i.test(first) && !phonesIn(first).length) return { candidates: fromSheet(t) };
  const r = await readText(t, { fetchImpl });
  return { candidates: r.candidates, note: r.reader ? '' : 'Read by pattern only: check the names.' };
}

/** Say which of these are already in the CRM. Writes nothing and names nobody else's lead. */
export async function preview(candidates) {
  if (!hasDb()) return candidates;
  await ensureCrmHubSchema();
  const out = [];
  for (const [i, c] of candidates.slice(0, COMMIT_MAX).entries()) {
    const id = { pk: phoneKey(c.phone || '') || null, email: String(c.email || '').toLowerCase() || null, handle: c.handle || null };
    // Looked up for the first few hundred only; the rest are matched at save anyway.
    const known = i < 500 ? ((await findLead(id)) ? 'lead' : (await findCustomerId(id)) ? 'customer' : null) : null;
    out.push({ ...c, known });
  }
  return out;
}

export async function commit(candidates, { channel, side, sourceDetail, assignTo }, viewer) {
  const list = Array.isArray(candidates) ? candidates : [];
  if (!list.length) throw new LeadError('Nothing ticked to add.');
  if (list.length > COMMIT_MAX) throw new LeadError(`Up to ${COMMIT_MAX} at a time.`);
  const ch = CHANNELS[channel] ? channel : 'import';
  // A rep's additions are theirs. The owner's go to whoever they pick, or the pool. Personal contacts stay with
  // the owner so friends and family never land on a rep's call list.
  const owner = viewer.admin ? (assignTo || (ch === 'contacts' ? viewer.email : null)) : viewer.email;
  const counts = { created: 0, repeat: 0, seen: 0, ignored: 0, empty: 0 };
  const failed = [];
  for (const c of list) {
    const who = phoneKey(c.phone || '') || String(c.email || '').toLowerCase() || c.handle || c.name;
    try {
      const r = await captureLead({
        ...c, channel: ch, side: side === 'rs' ? 'rs' : 'bb', sourceDetail: c.sourceDetail || sourceDetail || null,
        // The same file again adds nothing; the same person asking on another day is recorded again.
        externalKey: hashKey(ch, who, c.sent || c.thread || torontoToday(), c.at || '')
      }, { by: viewer.email, owner });
      counts[r.outcome]++;
    } catch (e) { failed.push({ name: c.name || c.phone || c.email, error: e.message }); }
  }
  if (counts.created && ch !== 'import' && ch !== 'contacts') await import('./flow-leads').then((m) => m.onNewLead()).catch(() => {});
  return { ...counts, failed: failed.slice(0, 20) };
}
