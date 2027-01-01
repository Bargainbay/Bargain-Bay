// Turning a client's spreadsheet into stops on the board.
//
// The work arrives as an Excel attachment, as rows typed into an email, and as
// PDF run sheets — three formats, one shape underneath: a table where each row
// is a stop. This module is only that: text in, job payloads out. It knows
// nothing about the page it's called from, so the email inbox can hand it the
// same rows later without any of this moving.
//
// Deliberately not clever. No AI, no guessing at prose — a dispatcher confirms
// the column mapping once and can see every row before anything is written,
// because a stop invented by a parser is a van sent to the wrong address.
import { matchClient } from './client-match';

// One row of a pasted table, split on whatever the sender used. Excel's
// clipboard is TAB-separated, a saved file is usually comma, and European
// exports are semicolons — sniffing beats asking.
export function sniffDelimiter(line) {
  const counts = [['\t', 0], [',', 0], [';', 0], ['|', 0]].map(([d]) => [d, line.split(d).length - 1]);
  const [best] = counts.sort((a, b) => b[1] - a[1]);
  return best[1] > 0 ? best[0] : '\t';
}

// A real CSV splitter: quoted fields can contain the delimiter, and "" is an
// escaped quote. Addresses are full of commas, so a naive split loses the city.
//
// A quote only OPENS a field when it is the field's first character. Anywhere
// else it is a literal — which on an appliance sheet it almost always is:
// `Whirlpool 36" Fridge` is inches. Treating that one as an opening quote
// swallowed every delimiter to the end of the line, so one product description
// silently ate the window, the order type and the notes and shifted the whole
// row left. Same rule the spreadsheets themselves follow.
function splitRow(line, delim) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else { quoted = false; }
      } else cur += ch;
    } else if (ch === '"' && cur === '') {
      quoted = true;
    } else if (ch === delim) {
      out.push(cur.trim()); cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

// The fields a stop can be built from, and the header names people actually
// use for them. Matching is loose (lowercased, punctuation stripped) because
// every client names their columns differently and nobody will rename them.
export const IMPORT_FIELDS = [
  // WHOSE work this is — the company we bill, not the person at the door.
  // Sheets that carry it per row are the reason a day's stops used to be filed
  // under the wrong company one card at a time. Kept distinct from "Client
  // Name", which on a consignee sheet means the customer.
  { key: 'clientName', label: 'Client (who we bill)', aliases: ['client', 'account', 'account name', 'bill to', 'billed to', 'billing', 'customer account', 'dealer', 'store', 'on behalf of', 'broker'] },
  { key: 'customerName', label: 'Customer', aliases: ['customer', 'customer name', 'name', 'consignee', 'client name', 'deliver to', 'receiver', 'company'] },
  // What we bill for the stop. Lands on the job's charge, so nobody types it per card.
  { key: 'charge', label: 'Price we charge', aliases: ['what we are charging', 'what we charge', 'charging', 'charge', 'our charge', 'price', 'delivery fee', 'delivery charge', 'delivery price', 'amount'] },
  { key: 'phone', label: 'Phone', aliases: ['phone', 'phone 1', 'tel', 'telephone', 'mobile', 'cell', 'contact', 'phone number'] },
  // A second number is worth keeping — it is the one that answers when the
  // first doesn't — but it belongs in the notes, not pretending to be the
  // number the driver taps.
  { key: 'phone2', label: 'Second phone', aliases: ['phone 2', 'alt phone', 'other phone', 'phone2', 'mobile 2'] },
  { key: 'email', label: 'Email', aliases: ['email', 'e mail'] },
  { key: 'address', label: 'Address', aliases: ['address', 'street', 'address1', 'delivery address', 'ship to', 'destination'] },
  // Unit / buzzer / suite. Its own column on every client sheet, and the part
  // a driver is standing outside without.
  { key: 'address2', label: 'Unit / extra address', aliases: ['additional address info', 'address 2', 'address2', 'unit', 'suite', 'apt', 'apartment', 'buzzer'] },
  { key: 'city', label: 'City', aliases: ['city', 'town', 'municipality'] },
  { key: 'postal', label: 'Postal code', aliases: ['postal', 'postal code', 'postalcode', 'postcode', 'zip'] },
  { key: 'jobDate', label: 'Date', aliases: ['date', 'delivery date', 'ship date', 'due', 'day'] },
  { key: 'windowStart', label: 'Window from', aliases: ['window start', 'from', 'start', 'earliest', 'time from', 'appt from'] },
  { key: 'windowEnd', label: 'Window to', aliases: ['window end', 'to', 'end', 'latest', 'time to', 'appt to'] },
  { key: 'items', label: "What's going", aliases: ['product description', 'item', 'items', 'description', 'goods', 'product', 'model', 'commodity', 'pieces'] },
  { key: 'reference', label: 'Reference / PO', aliases: ['ref', 'reference', 'po', 'po number', 'invoice', 'invoice #', 'invoice number', 'order', 'order number', 'bol', 'load', 'job'] },
  { key: 'notes', label: 'Notes', aliases: ['note', 'notes', 'instructions', 'comments', 'special', 'remarks'] },
  // Client sheets carry the how — "Drop Off, Room Of Choice", "In House
  // Delivery", "750 Lbs". It changes how the stop is worked, so it rides along
  // in the notes rather than being dropped for not fitting a field.
  { key: 'service', label: 'Service / order type', aliases: ['services', 'service', 'order type', 'service level', 'delivery type'] },
  // A column that is itself the answer ("Installation: Yes", "Haul away: 1").
  // Tagged on the job instead of being dropped or typed in again by hand.
  { key: 'installCol', label: 'Installation (yes/no)', aliases: ['install', 'installation', 'install required', 'installation required', 'install?'] },
  { key: 'haulCol', label: 'Haul away (yes/no)', aliases: ['haul away', 'haulaway', 'haul-away', 'removal', 'old unit removal', 'haul away?'] },
  { key: 'weight', label: 'Weight', aliases: ['weight', 'gross weight', 'gross weight lb', 'lbs', 'total weight'] },
  { key: 'extra', label: 'Anything else (into notes)', aliases: ['order type', 'type', 'origin hub', 'hub', 'qty', 'quantity', 'pieces', 'pcs'] },
  // The business we collect from, and separately the person to ask for. A BOL
  // names both and they are not the same thing.
  { key: 'pickupCompany', label: 'Shipper (company)', aliases: ['shipper', 'shipper name', 'pickup company', 'from company', 'origin name', 'consignor', 'vendor'] },
  { key: 'pickupName', label: 'Pickup contact', aliases: ['pickup contact', 'shipper contact', 'pickup name', 'from name', 'origin contact', 'contact at pickup'] },
  { key: 'pickupPhone', label: 'Pickup phone', aliases: ['pickup phone', 'shipper phone', 'from phone', 'origin phone'] },
  { key: 'pickupAddress', label: 'Pickup address', aliases: ['pickup', 'pickup address', 'from', 'from address', 'origin', 'collect from', 'shipper address'] },
  { key: 'pickupCity', label: 'Pickup city', aliases: ['pickup city', 'from city', 'origin city'] },
  { key: 'pickupPostal', label: 'Pickup postal', aliases: ['pickup postal', 'from postal', 'origin postal'] },
  { key: 'province', label: 'Province', aliases: ['province', 'prov', 'state', 'prov state', 'province state'] }
];

// #VALUE!, #N/A and friends are Excel telling itself something went wrong in a
// formula. They are not an address, and appending one puts "#VALUE!" on a run
// sheet a driver is reading in a van.
const EXCEL_ERRORS = /^#(value|n\/a|ref|div\/0|name|null|num)[!?]?$/i;
export const cell = (v) => {
  const t = String(v == null ? '' : v).trim();
  return EXCEL_ERRORS.test(t) ? '' : t;
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

// Does this first row look like headings rather than a stop? If half of it
// matches a known column name, it's a header; a sheet that starts straight into
// data keeps all its rows.
function looksLikeHeader(cells) {
  const known = cells.filter((c) => {
    const n = norm(c);
    return n && IMPORT_FIELDS.some((f) => f.aliases.includes(n) || norm(f.label) === n);
  }).length;
  return known >= Math.max(2, Math.ceil(cells.length / 3));
}

export function parseTable(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim() !== '');
  if (!lines.length) return { headers: [], rows: [] };
  const delim = sniffDelimiter(lines[0]);
  const grid = lines.map((l) => splitRow(l, delim));
  const width = Math.max(...grid.map((r) => r.length));
  const pad = (r) => Array.from({ length: width }, (_, i) => r[i] || '');

  if (looksLikeHeader(grid[0])) {
    return { headers: pad(grid[0]), rows: grid.slice(1).map(pad) };
  }
  return { headers: Array.from({ length: width }, (_, i) => `Column ${i + 1}`), rows: grid.map(pad) };
}

// Best guess at which column is which, so the common case is "looks right,
// import". Every guess is shown and overridable — the dispatcher confirms.
// Walk the FIELDS, not the headers, and let the strongest alias win.
//
// Header order used to decide it, which is how a sheet with both "Model" and
// "Product Description" put the SKU in the item line and threw the description
// away — Model simply came first. Now each field takes its best available
// header: an exact match on an early alias beats a loose match on a late one.
export function guessMapping(headers) {
  const map = {};
  const takenCol = new Set();
  const cols = headers.map((h) => norm(h));

  const score = (field, n) => {
    if (!n) return Infinity;
    if (norm(field.label) === n) return -1;                  // the field's own name
    const exact = field.aliases.indexOf(n);
    if (exact >= 0) return exact;                            // earlier alias = stronger
    // Whole words only: "unit price" is not a unit, and "total" is not "to".
    const has = (x, y) => ` ${x} `.includes(` ${y} `);
    if (/\b(price|total|amount|owing|cost|sale)\b/.test(n)) return Infinity;
    const loose = field.aliases.findIndex((a) => !['to', 'from', 'unit', 'amount'].includes(a) && (has(n, norm(a)) || has(a, n)));
    return loose >= 0 ? 100 + loose : Infinity;
  };

  // Score every field against every column, then hand out the strongest pairs
  // first. Walking the fields in order instead let an EARLIER field take a
  // column on a loose match that a LATER field named exactly — which is how a
  // "Client" field would quietly swallow the "Client Name" column that means
  // the customer. Strength decides, not declaration order.
  const pairs = [];
  IMPORT_FIELDS.forEach((field) => {
    cols.forEach((n, i) => {
      const sc = score(field, n);
      if (sc < Infinity) pairs.push({ key: field.key, col: i, sc });
    });
  });
  pairs.sort((a, b) => a.sc - b.sc);

  for (const p of pairs) {
    if (map[p.key] != null || takenCol.has(p.col)) continue;
    map[p.key] = p.col;
    takenCol.add(p.col);
  }
  return map;
}

// The shape of a sheet, as a stable key.
//
// A client's export looks the same every week — same columns, same order, same
// spelling. Fingerprinting the heading row is what lets the second import of
// that sheet map itself: the profile stored against this key already knows
// which column is which and who it's for. Sorted, so a client who moves a
// column still lands on the same profile; normalized, so capitals and
// punctuation drift doesn't mint a new one.
export function fingerprintHeaders(headers = []) {
  const parts = headers.map((h) => norm(h)).filter(Boolean).sort();
  if (parts.length < 3) return null;          // too thin to identify anything
  const joined = parts.join('|');
  // A short non-cryptographic digest — this is a cache key, not a secret.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < joined.length; i++) {
    h1 = Math.imul(h1 ^ joined.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + joined.charCodeAt(i) * (i + 1), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(36)}${h2.toString(36)}-${parts.length}`;
}

// Dates arrive as 2026-08-26, 26/08/2026, Aug 26 and Excel's own serial number.
// Anything we can't read with certainty is left blank rather than guessed at —
// a stop with no date waits in "To assign", which is visible; a stop on the
// wrong day is not.
export function normalizeDateCell(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // Excel serial: days since 1899-12-30.
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const dmy = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/);
  if (dmy) {
    let [, a, b, y] = dmy;
    if (y.length === 2) y = `20${y}`;
    // Ambiguous past the 12th: 08/09 could be either. Canada writes month
    // first often enough that we take the US reading and let the preview show
    // it — the dispatcher sees the date before anything is written.
    const month = Number(a) > 12 ? b : a;
    const day = Number(a) > 12 ? a : b;
    return `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  // "Jul - 04 - 2026", "Jul-04-2026", "July 4 2026" — a real client sheet writes
  // it with spaced hyphens, which Date() refuses outright.
  const cleaned = s.replace(/\s*-\s*/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const mdy = cleaned.match(/^([a-z]{3,9})\s+(\d{1,2})\s+(\d{4})$/i);
  if (mdy) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mi = months.indexOf(mdy[1].slice(0, 3).toLowerCase());
    if (mi >= 0) return `${mdy[3]}-${String(mi + 1).padStart(2, '0')}-${String(mdy[2]).padStart(2, '0')}`;
  }
  if (!/\d/.test(cleaned)) return '';
  // A date with no year ("26-Aug", "8/9") is this year's, or next year's when
  // that would be months ago. Left to Date() it becomes 2001.
  const now = new Date();
  const read = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? null : d; };
  let parsed = /\d{4}/.test(cleaned) ? read(cleaned) : read(`${cleaned} ${now.getFullYear()}`) || read(cleaned);
  if (parsed && !/\d{4}/.test(cleaned) && now - parsed > 180 * 86400000) parsed = read(`${cleaned} ${now.getFullYear() + 1}`) || parsed;
  if (!parsed || parsed.getFullYear() < now.getFullYear() - 1) return '';
  return parsed.toISOString().slice(0, 10);
}

// 8, 8:00, 08:00, 8am, 0800 → 08:00. Blank when it isn't a time.
export function normalizeTimeCell(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  // Excel stores a time as a fraction of the day: 0.375 is 9:00.
  if (/^0?\.\d+$/.test(s)) {
    const t = Math.round(Number(s) * 1440) % 1440;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }
  const m = s.match(/^(\d{1,2})[:.]?(\d{2})?\s*(am|pm)?$/);
  if (!m) return '';
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return '';
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// Where a Quebec-bound load actually goes.
//
// The owner's rule: "if you ever see a BOL that's going to Montreal or Quebec we
// just do the pick up, and drop it off to Burlington." So the DOCUMENT says
// Vaudreuil-Dorion QC, and the JOB is a transfer — collect from the shipper,
// drop at the cross-dock — with the real consignee kept in the notes because
// that is what the paperwork and the phone call will both refer to.
//
// The address is a constant rather than a guess: it is the drop already on the
// board for every one of these loads. Overridable, because a cross-dock can
// move and a code change should not be the way that gets fixed.
export const QUEBEC_DROP = {
  address: process.env.NEXT_PUBLIC_QC_DROP_ADDRESS || '1213 International Boulevard',
  city: process.env.NEXT_PUBLIC_QC_DROP_CITY || 'Burlington',
  postal: process.env.NEXT_PUBLIC_QC_DROP_POSTAL || 'L7L 0K3'
};

const QC_HINT = /\b(qc|quebec|québec)\b/i;
// In an address, only as the province at the end: "12 Quebec St, Guelph" is Ontario.
const QC_PROVINCE_END = /,\s*(qc|quebec|québec)\b[\s,.]*([a-z]\d[a-z]\s?\d[a-z]\d)?[\s,.]*(canada)?\s*$/i;
const QC_CITIES = /\b(montr[eé]al|laval|longueuil|gatineau|sherbrooke|trois[- ]rivi[eè]res|qu[eé]bec city|vaudreuil|dorval|brossard|terrebonne|lévis|levis)\b/i;

// Is this load bound for Quebec? Province first — it is the field that means it
// — then the city, because plenty of BOLs leave the province column blank.
export function isQuebecBound({ province, city, address }) {
  if (province && QC_HINT.test(province)) return true;
  if (province && province.trim()) return false;       // it said ON, believe it
  return QC_CITIES.test(city || '') || QC_HINT.test(city || '') || QC_PROVINCE_END.test(address || '');
}

// Rows + mapping → job payloads, each carrying whatever is wrong with it. The
// caller shows `problems` next to the row; only rows without a blocking one can
// be imported.
// "85", "$85.00", "1,250.50" → 85 / 1250.5. Blank when it is not a plain price.
export function parseMoney(v) {
  const t = String(v == null ? '' : v).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return n >= 0 && n < 100000 ? Math.round(n * 100) / 100 : null;
}

// "New Hamburg, Ontario" is a city AND a province in one cell.
const PROVINCES = /^(ontario|on|quebec|québec|qc|alberta|ab|british columbia|bc|manitoba|mb|saskatchewan|sk|nova scotia|ns|new brunswick|nb)$/i;
export function splitCityProvince(v) {
  const m = String(v || '').match(/^(.*?)[,\s]+([A-Za-z .]+)$/);
  if (m && PROVINCES.test(m[2].trim()) && m[1].trim()) return { city: m[1].trim().replace(/,$/, ''), province: m[2].trim() };
  return { city: String(v || '').trim(), province: '' };
}

// How far in the crew goes, and when the customer can be there, said in the
// service cell: "Drop Off, Room Of Choice Delivery After 4:30PM".
export function readServiceText(text) {
  const t = String(text || '');
  let shipmentType = null;
  if (/room of (your )?choice|white[\s-]?glove|in[\s-]?house/i.test(t)) shipmentType = 'white_glove';
  else if (/drop[\s-]?off|threshold|curb/i.test(t)) shipmentType = 'threshold';
  let windowStart = null;
  const after = t.match(/\bafter\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (after) {
    let h = Number(after[1]); const mi = after[2] ? Number(after[2]) : 0;
    const ap = (after[3] || (h < 8 ? 'pm' : '')).toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (h <= 23) windowStart = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
  }
  return { shipmentType, windowStart };
}

export function toJobs(rows, mapping, defaults = {}) {
  const at = (row, key) => (mapping[key] == null ? '' : cell(row[mapping[key]]));
  const clients = defaults.clients || [];
  const aliases = defaults.aliasesByClient || {};
  return rows.map((row) => {
    // A unit number is part of the address, not a footnote — the driver is
    // standing at the door with it.
    const address = [at(row, 'address'), at(row, 'address2')].filter(Boolean).join(', ');
    const reference = at(row, 'reference');
    // A pickup has to be somewhere a van can stop. Freight sheets put a HUB name
    // in the origin column — "Kitchener" — and taking that as an address turns
    // every stop into a transfer to nowhere. A street number is the test.
    const rawPickup = at(row, 'pickupAddress');
    const pickupAddress = /\d/.test(rawPickup) ? rawPickup : '';
    const pickupNote = rawPickup && !pickupAddress ? `from ${rawPickup}` : '';
    // A QC-bound load is OUR pickup and a drop at the cross-dock — not a drive to
    // Quebec. Applied only when the caller asks for it, and always visible in
    // the row's problems so nobody imports a redirected stop without seeing it.
    const cp = splitCityProvince(at(row, 'city'));
    const rowCity = cp.city;
    const province = at(row, 'province') || cp.province;
    const qc = defaults.quebecRule !== false
      && isQuebecBound({ province, city: rowCity, address });
    const qcNote = qc
      ? `QC load — final consignee ${[at(row, 'customerName'), address, rowCity, province].filter(Boolean).join(', ')}`
      : '';

    const notes = [
      reference ? `Ref ${reference}` : '',
      qcNote,
      pickupNote,
      at(row, 'service'),
      at(row, 'extra'),
      at(row, 'weight') ? `${at(row, 'weight')}` : '',
      at(row, 'phone2') ? `alt ${at(row, 'phone2')}` : '',
      at(row, 'notes')
    ].filter(Boolean).join(' · ');
    // Whose work this row is. A client named ON the row beats the one chosen
    // for the whole import, because a sheet that bothers to say it per row is a
    // sheet with more than one company in it. An unconfident read never wins —
    // it becomes a question, and the batch default stands until it's answered.
    const sheetClient = at(row, 'clientName');
    const matched = sheetClient ? matchClient(sheetClient, clients, aliases) : null;
    const rowClientId = matched?.confident ? matched.clientId : null;

    // Installation / haul-away, read off the sheet so nobody re-ticks them per stop.
    // Text anywhere in the service, notes or item cells counts, and so does a
    // dedicated column holding anything but a no. Added to the batch's own tags.
    const saysYes = (v) => !!v && !/^(no?|n\/a|none|0|false|-+)$/i.test(String(v).trim());
    const rowText = [at(row, 'service'), at(row, 'extra'), at(row, 'notes'), at(row, 'items')].join(' ');
    const rowServices = [...(defaults.services || [])];
    const addTag = (t) => { if (!rowServices.includes(t)) rowServices.push(t); };
    if (/\binstall/i.test(rowText) || saysYes(at(row, 'installCol'))) addTag('install');
    if (/haul[\s-]?away|haulaway/i.test(rowText) || saysYes(at(row, 'haulCol'))) addTag('haul_away');

    const svcRead = readServiceText([at(row, 'service'), at(row, 'notes'), at(row, 'extra')].join(' '));
    const charge = parseMoney(at(row, 'charge'));
    const job = {
      type: 'delivery',
      chargeAmount: charge,
      clientId: rowClientId || defaults.clientId || null,
      customerName: at(row, 'customerName'),
      phone: at(row, 'phone'),
      email: at(row, 'email'),
      address: qc ? QUEBEC_DROP.address : address,
      city: qc ? QUEBEC_DROP.city : rowCity,
      postal: qc ? QUEBEC_DROP.postal : at(row, 'postal'),
      jobDate: normalizeDateCell(at(row, 'jobDate')) || defaults.jobDate || null,
      windowStart: normalizeTimeCell(at(row, 'windowStart')) || svcRead.windowStart || null,
      windowEnd: normalizeTimeCell(at(row, 'windowEnd')) || (svcRead.windowStart && svcRead.windowStart < '21:00' && !at(row, 'windowStart') ? '21:00' : null),
      shipmentType: svcRead.shipmentType || defaults.shipmentType || null,
      services: rowServices,
      notes: [notes, saysYes(at(row, 'installCol')) && !/install/i.test(notes) ? 'Installation' : '', saysYes(at(row, 'haulCol')) && !/haul/i.test(notes) ? 'Haul away' : ''].filter(Boolean).join(' · ') || null,
      pickupCompany: pickupAddress ? at(row, 'pickupCompany') : null,
      pickupName: pickupAddress ? at(row, 'pickupName') : null,
      pickupPhone: pickupAddress ? at(row, 'pickupPhone') : null,
      pickupAddress: pickupAddress || null,
      pickupCity: pickupAddress ? at(row, 'pickupCity') : null,
      pickupPostal: pickupAddress ? at(row, 'pickupPostal') : null,
      // A redirected load is a transfer whether the sheet called it one or not.
      quebec: qc,
      // Split on ; and | only — NOT on commas. "One pallet - radiator, 175 lbs"
      // is one thing, and splitting it puts a phantom "175 lbs" line on a POD
      // the customer signs. A cell that reads "Fridge, Washer" stays one line,
      // which prints fine; an invented line does not.
      items: at(row, 'items').replace(/\s*\n\s*/g, ' ').split(/\s*[;|]\s*/).map((d) => d.trim()).filter(Boolean).map((d) => ({ description: d }))
    };
    const problems = [];
    // Say who it landed under whenever the sheet had an opinion — a silent
    // match is the same experience as a silent mistake.
    if (matched?.confident) {
      problems.push({ kind: 'client_matched', text: `“${sheetClient}” → ${matched.client.name} (${matched.why})`, info: true });
    } else if (sheetClient && matched?.clientId) {
      problems.push({
        kind: 'client_unsure',
        text: `“${sheetClient}” — ${matched.why}. Left as ${defaults.clientName || 'no client'} until you confirm.`,
        suggest: { clientId: matched.clientId, name: matched.client.name, alternatives: matched.alternatives }
      });
    } else if (sheetClient) {
      problems.push({
        kind: 'client_unknown',
        text: `“${sheetClient}” isn’t a client I know.`,
        suggest: { clientId: null, name: sheetClient, alternatives: matched?.alternatives || [] }
      });
    }
    if (qc) {
      problems.push({ kind: 'quebec', text: `Quebec load → pickup only, dropping at ${QUEBEC_DROP.city}`, info: true });
      // Redirected to a cross-dock with nowhere to collect from is not a job.
      if (!job.pickupAddress) problems.push({ kind: 'no_pickup', text: 'no pickup address on the BOL', blocking: true, asks: 'pickupAddress' });
    }
    const odd = ['windowStart', 'windowEnd'].map((k) => at(row, k)).filter((v) => v && !normalizeTimeCell(v));
    if (odd.length && !job.windowStart) problems.push({ kind: 'bad_time', text: `couldn’t read the time “${odd[0]}”`, asks: 'window' });
    // The one thing a stop cannot be without.
    if (!job.address) problems.push({ kind: 'no_address', text: 'no address', blocking: true, asks: 'address' });
    if (!job.jobDate) problems.push({ kind: 'no_date', text: 'no date — it will wait in “To assign”', asks: 'jobDate' });
    if (job.windowStart && job.windowEnd && job.windowEnd <= job.windowStart) {
      problems.push({ kind: 'bad_window', text: 'window ends before it starts', asks: 'window' });
      job.windowStart = null; job.windowEnd = null;
    }
    return {
      job,
      problems,
      // What the sheet said, kept alongside what we made of it — the voice
      // agent has to be able to read the row back in the client's own words.
      sheetClient: sheetClient || null,
      blocking: !job.address || (qc && !job.pickupAddress),
      // Anything that isn't purely informational still wants a human's eye.
      needsReview: problems.some((p) => !p.info)
    };
  });
}

// Problems are objects so the voice agent can act on them; every surface that
// only wants to print them goes through here.
export const problemText = (p) => (typeof p === 'string' ? p : p?.text || '');
