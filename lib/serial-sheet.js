// A supplier (SecondShop) sends a sheet of BOL / MODEL / SERIAL with the serial
// column blank and asks for it back. This fills it from RS Ops. Pure functions:
// no database, no mail (see lib/manager-tools-n.js for those).
//
// Rules that must hold: a serial is only written when it looks complete — a
// wrong serial sent to a supplier is worse than a blank one. A unit RS Ops has
// not checked in carries the supplier's own placeholder number, never a serial.
import zlib from 'zlib';
import { zipStore } from './zip-lite';
import { readXlsx } from './xlsx-lite';

const norm = (m) => String(m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Same appliance, other colour code (…BGG on their sheet, …BWW on the invoice).
const sameModel = (a, b) => norm(a) === norm(b);
const nearModel = (a, b) => norm(a).length > 8 && norm(a).slice(0, -2) === norm(b).slice(0, -2);

export function cleanSerial(raw, brand = '') {
  const parts = String(raw || '').toUpperCase().replace(/S\s*\/\s*N\s*:?/g, ' ').trim().split(/\s+/);
  // "541381 541381AZB…" — a prefix typed twice.
  while (parts.length > 1 && parts[1].startsWith(parts[0])) parts.shift();
  const s = parts.join('').replace(/[^A-Z0-9]/g, '');
  // Midea serials are 22 characters starting 541; anything else is a typo.
  const ok = /midea/i.test(brand) ? s.length === 22 && s.startsWith('541') : s.length >= 6 && !/^800\d{5}$/.test(s);
  return ok ? s : '';
}

export function noteFor(u) {
  if (!u.arrived) return 'Not checked in yet - serial to follow.';
  const out = [];
  if (u.workStatus === 'Working') out.push('Working.');
  else if (u.workStatus) out.push(`NOT WORKING PROPERLY${u.issues?.length ? ` - ${u.issues.join(', ').toLowerCase()}` : ''}.`);
  else out.push('Not tested yet.');
  const d = String(u.damage || '').trim().replace(/\.+$/, '');
  if (/^no damage$/i.test(d)) out.push('No damage noted.');
  else if (d) out.push(`${d}.`);
  else if (u.scrDent) out.push('Scratch/dent.');
  return out.join(' ');
}

// Their grid -> blocks of rows, one block per BOL. Row numbers are 1-based.
export function parseBlocks(buffer) {
  const xml = sheetXml(unzipAll(buffer));
  const cells = cellsByRow(buffer, xml);
  const head = [...cells.entries()].find(([, c]) => c.some((v) => /^model/i.test(v)) && c.some((v) => /^serial/i.test(v)));
  if (!head) return null;
  const [headRow, h] = head;
  const mc = h.findIndex((v) => /^model/i.test(v));
  const sc = h.findIndex((v) => /^serial/i.test(v));
  const blocks = [];
  for (const [row, c] of cells) {
    if (row <= headRow || !c[mc]) continue;
    if (c[0] || !blocks.length) blocks.push({ bol: c[0] || '', rows: [] });
    blocks[blocks.length - 1].rows.push({ row, model: c[mc], serial: c[sc] || '' });
  }
  return blocks.length ? { headRow, serialCol: sc, blocks } : null;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const bolDate = (bol) => {
  const m = /(\d{2})([A-Z]{3})(\d{4})/.exec(String(bol).toUpperCase());
  const mon = m ? MONTHS.indexOf(m[2]) : -1;
  return mon < 0 ? null : Date.UTC(+m[3], mon, +m[1]);
};
const invNo = (v) => Number((String(v).match(/\d+/g) || []).pop() || 0);

// Pair one block with one lot's units. Returns [unit] in the block's row order,
// or null when the lot does not hold every model.
function pair(rows, units, swaps = 0) {
  const left = [...units].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  const out = [];
  for (const same of [sameModel, nearModel]) {
    rows.forEach((r, i) => {
      if (out[i]) return;
      const at = left.findIndex((u) => same(r.model, u.model));
      if (at >= 0) out[i] = left.splice(at, 1)[0];
    });
  }
  // A unit that arrived as something else: same-sized load, only a few rows off.
  if (swaps && units.length === rows.length && left.length <= swaps && left.length < rows.length / 2) {
    rows.forEach((_, i) => { if (!out[i]) out[i] = left.shift(); });
  }
  return rows.every((_, i) => out[i]) ? out : null;
}

// Their sheet lists loads oldest first, and supplier invoice numbers rise with
// them, so each block takes the earliest unused lot after the one before it.
export function matchSheet(blocks, units, { now = Date.now() } = {}) {
  const lots = new Map();
  for (const u of units) {
    if (!u.invoice) continue;
    if (!lots.has(u.lot)) lots.set(u.lot, { invoice: u.invoice, at: Date.parse(u.lotAt) || 0, units: [] });
    lots.get(u.lot).units.push(u);
  }
  const ordered = [...lots.values()].sort((a, b) => invNo(a.invoice) - invNo(b.invoice));
  let after = 0;
  const rows = [];
  const problems = [];
  const seen = new Map();
  for (const block of blocks) {
    const dated = bolDate(block.bol);
    const floor = dated ? dated - 2 * 86400_000 : after ? 0 : now - 75 * 86400_000;
    const open = ordered.filter((l) => invNo(l.invoice) > after && l.at >= floor);
    const fit = (swaps) => open.map((l) => ({ l, got: pair(block.rows, l.units, swaps) })).filter((x) => x.got);
    let fits = fit(0);
    if (!fits.length) fits = fit(1);
    const hit = fits.find((x) => x.l.units.length === block.rows.length) || fits[0];
    if (!hit) {
      problems.push(`${block.bol}: no load in RS Ops matches these ${block.rows.length} unit(s). Left blank${blocks.filter((b) => b.bol === block.bol).length > 1 ? ' (that BOL number is on their sheet twice)' : ''}.`);
      // The second entry of a repeated BOL is left exactly as they sent it.
      const repeat = blocks.indexOf(block) !== blocks.findIndex((b) => b.bol === block.bol);
      for (const r of block.rows) rows.push({ ...r, bol: block.bol, serial: '', note: repeat ? '' : 'Serial to follow.' });
      continue;
    }
    after = invNo(hit.l.invoice);
    block.rows.forEach((r, i) => {
      const u = hit.got[i];
      const serial = u.arrived ? cleanSerial(u.serial, u.brand) : '';
      let note = noteFor(u);
      if (u.arrived && !serial) {
        note = `${note} Serial to follow.`;
        problems.push(`${u.id} (${u.model}): serial in RS Ops "${u.serial || 'blank'}" is not complete. Read it off the unit.`);
      }
      if (serial && seen.has(serial)) problems.push(`${u.id} and ${seen.get(serial)} have the same serial.`);
      if (serial) seen.set(serial, u.id);
      if (!sameModel(r.model, u.model)) {
        const was = u.arrived ? `Came in as ${u.model}, not ${r.model}.` : `Invoice shows ${u.model}, not ${r.model}.`;
        note = `${was} ${note}`;
        problems.push(`${block.bol}: ${was}`);
      }
      rows.push({ ...r, bol: block.bol, serial, note, sku: u.id, arrived: u.arrived });
    });
  }
  const waiting = rows.filter((r) => r.arrived === false).length;
  if (waiting) problems.push(`${waiting} unit(s) are not checked into RS Ops. That is fine only for units still on their way; anything already picked up should be scanned in: ${[...new Set(rows.filter((r) => r.arrived === false).map((r) => r.bol))].join(', ')}.`);
  return { rows, problems: [...new Set(problems)], filled: rows.filter((r) => r.serial).length, total: rows.length };
}

// ── Writing into THEIR file, so their layout comes back untouched ────────────
function unzipAll(buffer) {
  const buf = Buffer.from(buffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('That file is not an .xlsx spreadsheet.');
  let p = buf.readUInt32LE(eocd + 16);
  const files = [];
  for (let n = 0; n < buf.readUInt16LE(eocd + 10); n++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const raw = buf.subarray(start, start + size);
    files.push({ name, data: method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw) });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}
const SHEET = 'xl/worksheets/sheet1.xml';
const sheetXml = (files) => {
  const f = files.find((x) => x.name === SHEET);
  if (!f) throw new Error('That spreadsheet has no first sheet.');
  return f.data.toString('utf8');
};
// readXlsx drops blank rows, so line its rows back up with their real numbers.
function cellsByRow(buffer, xml) {
  const numbers = [...xml.matchAll(/<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)]
    .filter((m) => /<(v|t)\b[^>]*>[^<]*\S/.test(m[2] || '')).map((m) => Number(m[1]));
  const grid = readXlsx(buffer).rows;
  return new Map(grid.map((cells, i) => [numbers[i], cells]));
}

const LETTER = (i) => String.fromCharCode(65 + i);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function setCell(xml, ref, value) {
  const row = ref.replace(/[A-Z]+/, ''), col = ref.replace(/\d+/, '');
  const cell = (style) => `<c r="${ref}"${style ? ` s="${style}"` : ''} t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
  const own = new RegExp(`<c r="${ref}"(?: [^>]*?)?(?:/>|>[\\s\\S]*?</c>)`);
  const found = xml.match(own);
  if (found) return xml.replace(own, () => cell(found[0].match(/ s="(\d+)"/)?.[1]));
  return xml.replace(new RegExp(`(<row r="${row}"[^>]*?)(/>|>([\\s\\S]*?)</row>)`), (all, open, end, inner = '') => {
    const next = [...inner.matchAll(/<c r="([A-Z]+)\d+"/g)].find((c) => c[1].length > col.length || (c[1].length === col.length && c[1] > col));
    const at = next ? next.index : inner.length;
    return `${open}>${inner.slice(0, at)}${cell()}${inner.slice(at)}</row>`;
  });
}

export function fillSheet(buffer, { headRow, serialCol }, rows) {
  const files = unzipAll(buffer);
  const notes = LETTER(serialCol + 1);
  let xml = setCell(sheetXml(files), `${notes}${headRow}`, 'NOTES');
  for (const r of rows) {
    if (r.serial) xml = setCell(xml, `${LETTER(serialCol)}${r.row}`, r.serial);
    if (r.note) xml = setCell(xml, `${notes}${r.row}`, r.note);
  }
  // Widen the notes column where their file declares column widths.
  const n = serialCol + 2;
  xml = xml.replace(/<col min="(\d+)" max="(\d+)"([^>]*?)\/>/g, (all, a, b, rest) => {
    if (n < +a || n > +b) return all;
    const col = (x, y, r) => (x > y ? '' : `<col min="${x}" max="${y}"${r}/>`);
    return col(+a, n - 1, rest) + `<col min="${n}" max="${n}" width="52" customWidth="1"/>` + col(n + 1, +b, rest);
  });
  files.find((f) => f.name === SHEET).data = Buffer.from(xml, 'utf8');
  return zipStore(files);
}
