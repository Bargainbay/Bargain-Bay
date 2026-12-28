// A spreadsheet, a Facebook/Meta lead export or a Google Contacts export -> candidates. No column picking:
// headings are recognised, and any column that is not recognised is kept in the note.
import { parseTable } from './stop-import';
import { digits10, emailsIn, phonesIn, wantedFrom } from './crm-rules';

const h = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const COLS = {
  name: ['name', 'full name', 'contact', 'contact name', 'customer', 'customer name', 'client', 'lead name'],
  first: ['first name', 'first', 'given name'],
  last: ['last name', 'last', 'surname', 'family name'],
  company: ['company', 'company name', 'business', 'organization', 'organization name'],
  phone: ['phone', 'phone number', 'mobile', 'cell', 'telephone', 'contact number', 'number', 'phone 1 value', 'mobile phone', 'whatsapp number'],
  email: ['email', 'e mail', 'email address', 'e mail 1 value'],
  wanted: ['wanted', 'looking for', 'product', 'item', 'interest', 'what are you looking for', 'appliance', 'request'],
  note: ['note', 'notes', 'comment', 'comments', 'message', 'details'],
  date: ['date', 'created', 'created time', 'created at']
};
const SKIP = /^(id|ad id|ad name|adset|adset id|adset name|campaign id|campaign name|form id|form name|is organic|platform)$/;

export const SHEET_MAX = 2000;

export function fromSheet(text) {
  const table = parseTable(String(text || ''));
  let { headers, rows } = table;
  if (headers.length && /^Column 1$/.test(headers[0]) && rows.length) { headers = rows[0]; rows = rows.slice(1); }
  const col = {};
  for (const [f, names] of Object.entries(COLS)) {
    const i = headers.findIndex((x) => names.includes(h(x)));
    if (i >= 0) col[f] = i;
  }
  const out = [];
  for (const r of rows.slice(0, SHEET_MAX)) {
    const get = (f) => (col[f] != null ? String(r[col[f]] ?? '').trim() : '');
    const whole = r.join(' \u00b7 ');
    let phone = digits10(get('phone').replace(/^p:/i, ''));
    if (phone.length !== 10) phone = phonesIn(whole)[0] || '';
    const email = (emailsIn(get('email'))[0] || emailsIn(whole)[0] || '');
    const name = get('name') || [get('first'), get('last')].filter(Boolean).join(' ');
    const company = get('company');
    if (!phone && !email && !name && !company) continue;
    const used = new Set(Object.values(col));
    const extra = headers.map((x, i) => (!used.has(i) && !SKIP.test(h(x)) && String(r[i] ?? '').trim() ? `${x}: ${r[i]}` : null)).filter(Boolean);
    const message = [get('note'), ...extra].filter(Boolean).join('; ').slice(0, 1000);
    const wanted = get('wanted').slice(0, 200);
    const d = get('date') ? new Date(get('date')) : null;
    out.push({
      name, company, phone, email, wanted, wantedCategory: wantedFrom(`${wanted} ${message}`), message,
      at: d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined
    });
  }
  return out;
}
