// The CRM's pure rules: channels, reading contact details out of exports, scoring and stock matching.
// No database and no app imports beyond vocabulary, so the browser can use the same parsers (the Facebook
// download is read on the phone and never uploaded whole).

// key -> label, the lead `source` it is filed under (lead-rules LEAD_SOURCES_HUB), and whether it is somebody
// reaching out to US (which puts them in "waiting on us").
export const CHANNELS = {
  receptionist: { label: 'Phone receptionist', source: 'phone', inbound: true },
  call:         { label: 'Phone call', source: 'phone', inbound: true },
  text:         { label: 'Text message', source: 'phone', inbound: true },
  instagram:    { label: 'Instagram', source: 'social', inbound: true },
  messenger:    { label: 'Facebook Messenger', source: 'social', inbound: true },
  marketplace:  { label: 'Facebook Marketplace', source: 'marketplace', inbound: true },
  whatsapp:     { label: 'WhatsApp (lead team)', source: 'lead_team', inbound: true },
  website:      { label: 'Website', source: 'website', inbound: true },
  visit:        { label: 'Visit request', source: 'website', inbound: true },
  quote:        { label: 'Quote', source: 'website', inbound: true },
  staff_quote:  { label: 'Quote by staff', source: null, inbound: false },
  booking:      { label: 'RS booking request', source: 'website', inbound: true },
  cart:         { label: 'Abandoned cart', source: 'website', inbound: true },
  walk_in:      { label: 'Walk-in', source: 'walk_in', inbound: false },
  referral:     { label: 'Referral', source: 'referral', inbound: true },
  contacts:     { label: 'Phone contacts', source: 'imported', inbound: false },
  import:       { label: 'Imported list', source: 'imported', inbound: false }
};
export const channelLabel = (k) => CHANNELS[k]?.label || k || '';
/** The channels a person may pick when adding leads by hand. */
export const MANUAL_CHANNELS = ['whatsapp', 'marketplace', 'messenger', 'call', 'text', 'walk_in', 'referral', 'instagram', 'website', 'contacts', 'import'];

const str = (v, n = 500) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

// ---- phones and emails --------------------------------------------------
// North American numbers only: an order number or a price must not read as a phone.
const PHONE_RE = /(?<![\d$])(?:\+?1[\s.\-]?)?\(?[2-9]\d{2}\)?[\s.\-]?[2-9]\d{2}[\s.\-]?\d{4}(?![\d])/g;
const EMAIL_RE = /[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/gi;
export const digits10 = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? d.slice(1) : d; };
export const phonesIn = (text) => [...new Set((String(text || '').match(PHONE_RE) || []).map(digits10))];
export const emailsIn = (text) => [...new Set((String(text || '').match(EMAIL_RE) || []).map((e) => e.toLowerCase()))];
export const isTollFree = (phone) => /^(800|833|844|855|866|877|888)/.test(digits10(phone));

// ---- what they are after -------------------------------------------------
// Order matters: "dishwasher" before "washer", "washer and dryer" before either.
const WANT = [
  ['laundry_set', /washer\s*(and|&|\/|\+)\s*dryer|laundry (set|pair|pedestal)/i],
  ['dishwasher', /dish\s*washer/i],
  ['wall_oven', /wall\s*oven/i],
  ['cooktop', /cook\s*top/i],
  ['range', /\b(stove|range)(s)?\b(?!\s*hood)/i],
  ['microwave', /microwave|range\s*hood|\bhood\b/i],
  ['freezer', /(chest|upright|deep)\s*freezer|\bfreezer\b(?![^.]{0,12}(bottom|top))/i],
  ['refrigerator', /fridge|refrigerator|french\s*door/i],
  ['washer', /\bwasher\b|washing machine/i],
  ['dryer', /\bdryer\b/i]
];
// Things that share a word with an appliance but are not one.
const NOT_APPLIANCE = /\b(hair|blow)[\s-]*dryer|heated comb|air\s*fryer/gi;
export const wantedFrom = (text) => { const t = String(text || '').replace(NOT_APPLIANCE, ''); return (WANT.find(([, re]) => re.test(t)) || [null])[0]; };

const UNIT_RE = {
  refrigerator: /refrigerator|fridge/i, range: /\brange\b|stove/i, cooktop: /cooktop/i, wall_oven: /wall oven/i,
  dishwasher: /dishwasher/i, washer: /\bwashers?\b|washing/i, dryer: /\bdryers?\b/i, laundry_set: /\bwashers?\b|\bdryers?\b|laundry/i,
  microwave: /microwave|hood/i, freezer: /freezer/i
};

/** Units on sale that answer what a lead asked for. A brand or size they named narrows it, never empties it. */
export function matchUnits(lead, units, limit = 6) {
  const cat = lead?.wanted_category || wantedFrom(lead?.wanted);
  const re = UNIT_RE[cat];
  if (!re) return [];
  let list = (units || []).filter((u) => {
    const kind = String(u.category || '');
    if (!re.test(kind)) return false;
    if (cat === 'range' && /hood/i.test(kind)) return false;
    if (cat === 'refrigerator' && /^freezer/i.test(kind)) return false;
    return true;
  });
  // Cheapest first, then narrowed by whatever they (or the note about them) named.
  list = [...list].sort((a, b) => Number(a.price) - Number(b.price));
  const said = `${lead.wanted || ''} ${lead.last_note || ''}`.toLowerCase();
  const narrow = (f) => { const n = list.filter(f); if (n.length) list = n; };
  if (cat === 'microwave') {
    const hood = /hood/.test(said) && !/microwave/.test(said);
    list = list.filter((u) => /hood/i.test(u.category) === hood);
  }
  const brands = [...new Set(list.map((u) => String(u.make || '').toLowerCase()).filter((m) => m.length > 1))]
    .filter((m) => new RegExp(`\\b${m.replace(/[^a-z0-9]+/g, '.?')}\\b`).test(said));
  if (brands.length) narrow((u) => brands.includes(String(u.make || '').toLowerCase()));
  const size = said.match(/\b(24|27|30|33|36|48)\s*(?:"|''|in\b|inch)/);
  if (size) narrow((u) => new RegExp(`\\b${size[1]}\\s*(?:"|”|in\\b|inch|-inch)`, 'i').test(u.title || ''));
  return list.slice(0, limit);
}

// ---- how urgent ----------------------------------------------------------
/** 0-100 with the reasons, so nobody has to trust a number they cannot check. */
export function scoreLead(l, { matches = 0, now = Date.now() } = {}) {
  const why = [];
  let n = 0;
  const add = (pts, label) => { n += pts; why.push(label); };
  if (l.waiting) add(35, 'waiting on us');
  const age = (now - new Date(l.inbound_at || l.created_at).getTime()) / 3600000;
  if (age < 1) add(30, 'in the last hour');
  else if (age < 24) add(20, 'today');
  else if (age < 24 * 7) add(10, 'this week');
  if (matches) add(15, 'we have it in stock');
  if (l.customer_id) add(10, 'bought before');
  if (l.source === 'referral' || l.source === 'walk_in') add(10, l.source === 'referral' ? 'referred' : 'walked in');
  if (l.temperature === 'hot') add(15, 'marked hot');
  else if (l.temperature === 'warm') add(5, 'warm');
  if (['meeting', 'proposal'].includes(l.stage)) add(10, l.stage === 'proposal' ? 'has a quote' : 'visit booked');
  if (l.next_step_due) add(15, 'follow-up due');
  if (!l.phone && !l.email) { n -= 15; why.push('no phone or email'); }
  return { score: Math.max(0, Math.min(100, n)), why };
}

// ---- WhatsApp chat export ------------------------------------------------
// iPhone: "[2026-12-28, 3:04:11 PM] Name: text"   Android: "2026-12-28, 3:04 p.m. - Name: text"
const WA_LINE = /^\u200e?\[?(\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4}),?\s+(\d{1,2}[:.]\d{2}(?:[:.]\d{2})?(?:\s?[ap]\.?\s?m\.?)?)\]?\s*(?:-\s)?([^:]{1,60}?):\s(.*)$/i;

export function whatsappMessages(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/[\u200e\u200f]/g, '').replace(/[\u202f\u00a0]/g, ' ');
    const m = line.match(WA_LINE);
    if (m) out.push({ date: m[1], time: m[2], sender: m[3].trim(), text: m[4] });
    else if (out.length && line.trim()) out[out.length - 1].text += `\n${line}`;
  }
  return out;
}

/**
 * Lead teams post a customer as one message, or as a few in a row (name, then number). A block is one sender's
 * consecutive messages; each block holding a phone or email yields one candidate per number.
 */
export function whatsappBlocks(text) {
  const blocks = [];
  for (const m of whatsappMessages(text)) {
    const last = blocks[blocks.length - 1];
    const hasContact = phonesIn(m.text).length || emailsIn(m.text).length;
    if (last && last.sender === m.sender && last.date === m.date && !(last.hasContact && hasContact)) {
      last.text += `\n${m.text}`;
      last.hasContact = last.hasContact || !!hasContact;
    } else blocks.push({ ...m, hasContact: !!hasContact });
  }
  return blocks.filter((b) => b.hasContact);
}

const NAME_LINE = /^(?:(?:customer|client|lead)\s*)?name\s*[:\-=]\s*(.{2,60})$/i;
function guessName(text) {
  const lines = String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);
  for (const l of lines) { const m = l.match(NAME_LINE); if (m) return str(m[1], 80); }
  const first = (lines[0] || '').replace(PHONE_RE, '').replace(EMAIL_RE, '').replace(/[,:\-–|]+$/g, '').trim();
  return /^[A-Za-zÀ-ɏ' .]{2,40}$/.test(first) && first.split(' ').length <= 4
    && !/\b(hi|hello|hey|lead|new|customer|client|looking|need|want|call|please)\b/i.test(first) ? first : '';
}

/** Candidates from any block of text with a contact in it, without a reader. */
export function candidateFromBlock(text, extra = {}) {
  const phones = phonesIn(text), emails = emailsIn(text);
  if (!phones.length && !emails.length) return [];
  const want = wantedFrom(text);
  return (phones.length ? phones : ['']).slice(0, 10).map((p, i) => ({
    name: i === 0 ? guessName(text) : '', phone: p, email: emails[i] || '',
    wantedCategory: want, message: str(text, 1000), ...extra
  }));
}

/** The export writes dates the way the phone is set up; work out which number is the day. */
export function whatsappDate(date, time) {
  const n = String(date).split(/[\/.\-]/).map(Number);
  const t = String(time).match(/^(\d{1,2})[:.](\d{2})(?:[:.]\d{2})?\s*([ap])?/i);
  if (n.length !== 3 || !t) return undefined;
  let [y, m, d] = n[0] > 31 ? n : [n[2], n[0], n[1]];
  if (m > 12) [m, d] = [d, m];
  if (y < 100) y += 2000;
  let h = Number(t[1]);
  if (t[3]) h = (h % 12) + (t[3].toLowerCase() === 'p' ? 12 : 0);
  const out = new Date(y, m - 1, d, h, Number(t[2]));
  return Number.isNaN(out.getTime()) || m < 1 || m > 12 ? undefined : out.toISOString();
}

export function fromWhatsapp(text) {
  return whatsappBlocks(text).flatMap((b) => candidateFromBlock(b.text, { sourceDetail: b.sender, sent: `${b.date} ${b.time}`, at: whatsappDate(b.date, b.time) }));
}

// ---- phone contacts (.vcf) ----------------------------------------------
export function fromVcf(text) {
  const out = [];
  const unfolded = String(text || '').replace(/\r?\n[ \t]/g, '');
  for (const card of unfolded.split(/BEGIN:VCARD/i).slice(1)) {
    const get = (key) => [...card.matchAll(new RegExp(`^(?:item\\d+\\.)?${key}(?:;[^:\\n]*)?:(.*)$`, 'gim'))].map((m) => m[1].trim());
    const name = str(get('FN')[0] || (get('N')[0] || '').split(';').filter(Boolean).reverse().join(' '), 120).replace(/\\,/g, ',');
    const phone = digits10(get('TEL')[0]);
    const email = (get('EMAIL')[0] || '').toLowerCase();
    const company = str((get('ORG')[0] || '').replace(/;+$/, '').replace(/;/g, ' '), 120);
    if (phone.length === 10 || email) out.push({ name, company, phone: phone.length === 10 ? phone : '', email, message: str(get('NOTE')[0], 500) });
  }
  return out;
}

// ---- Facebook "Download your information" messages ------------------------
// Facebook writes UTF-8 bytes as if they were Latin-1.
function unmojibake(s) {
  const t = String(s || '');
  if (!/[\u0080-\u00ff]/.test(t) || /[^\u0000-\u00ff]/.test(t)) return t;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(t, (c) => c.charCodeAt(0))); } catch { return t; }
}

// Two shapes: the standard download (sender_name / content / timestamp_ms, participants as {name}) and the
// separate download of encrypted chats (senderName / text / timestamp, participants as plain names).
const fbName = (p) => unmojibake(typeof p === 'string' ? p : p?.name);

/** One thread file -> at most one candidate. `me` is the account owner's name. */
export function fromFacebookThread(json, me = '') {
  const msgs = (Array.isArray(json?.messages) ? json.messages : []).map((m) => ({
    sender: unmojibake(m.sender_name ?? m.senderName), content: unmojibake(m.content ?? m.text), at: Number(m.timestamp_ms ?? m.timestamp) || 0
  }));
  const people = (json?.participants || []).map(fbName).filter((n) => n && n !== me);
  if (people.length !== 1 || !msgs.length) return null;
  const theirs = msgs.filter((m) => m.sender === people[0] && m.content).sort((a, b) => a.at - b.at);
  if (!theirs.length) return null;
  const all = theirs.map((m) => m.content).join('\n');
  const title = unmojibake(json.title || json.threadName || '');
  const last = theirs[theirs.length - 1];
  return {
    name: people[0], phone: phonesIn(all)[0] || '', email: emailsIn(all)[0] || '',
    wantedCategory: wantedFrom(`${title}\n${all}`),
    message: str(last.content, 500),
    at: last.at ? new Date(last.at).toISOString() : undefined,
    thread: str(json.thread_path || title, 200)
  };
}

/** The account owner is the one name present in (nearly) every thread. */
export function facebookOwner(threads) {
  const count = new Map();
  for (const t of threads) for (const p of t?.participants || []) { const n = fbName(p); count.set(n, (count.get(n) || 0) + 1); }
  const [top] = [...count.entries()].sort((a, b) => b[1] - a[1]);
  return top && top[1] > 1 ? top[0] : '';
}
