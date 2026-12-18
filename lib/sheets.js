// Google Sheets read/write for the master tracker (now a NATIVE Google Sheet).
//   The tracker used to be an uploaded .xlsx, which the Sheets API can't write —
//   so we downloaded its bytes (SheetJS) to read and couldn't write back. Now it's
//   a native Sheet, so we read AND write through the Sheets API: read the Main tab
//   values, turn them into CSV, and reuse lib/csv.parseTrackerCsv (shared with the
//   keyless CSV import). Writing (append a unit / set Status) needs the sheet
//   shared with the service account as Editor.
import { google } from 'googleapis';
import { outbound } from './environment';
import { parseTrackerCsv } from './csv';
import { CONSIGNMENT_VENDOR_UPLIFT_PCT, VENDOR_LIST_RULES, vendorListPrice, LIKE_NEW, LIKE_NEW_PCT, INTAKE_CONDITIONS } from './constants';
import { wrapPriceFormula, unwrapPriceFormula, isWrapped, wrapListFormula, unwrapListFormula, upgradeLegacyUplift, hasListRule } from './vendor-formula';
import { RETURNED_STATUS, excludeReturnedFromTotal, excludeReturnedFromLotSum } from './returned-formula';
// `stock-match` imports nothing at all, so this cannot close a cycle.
import { invoiceCellBlocked } from './stock-match';
import { wrapGradeFormula, unwrapGradeFormula, GRADES_TAB } from './grade-formula';
import { wrapLikeNewFormula, unwrapLikeNewFormula } from './like-new-formula';

export function sheetsConfigured() {
  return !!(
    (process.env.GOOGLE_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_JSON) &&
    (process.env.DRIVE_FILE_ID || process.env.SHEET_ID || process.env.GOOGLE_SHEETS_ID)
  );
}

// Drive file ID of the master tracker .xlsx (share it with the service account as Viewer).
// Kept under SHEET_ID for backwards-compat with the existing workflow secret.
function sourceFileId() {
  return process.env.DRIVE_FILE_ID || process.env.SHEET_ID || process.env.GOOGLE_SHEETS_ID;
}

function auth() {
  const raw = process.env.GOOGLE_CREDENTIALS || process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('GOOGLE_CREDENTIALS not set');
  const creds = raw.trim().startsWith('{') ? JSON.parse(raw) : require(raw);
  return new google.auth.GoogleAuth({
    credentials: creds,
    // drive: copy the shared .xlsx to a temp Sheet and delete it afterwards.
    // spreadsheets: read values from that temp Sheet.
    scopes: [
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/spreadsheets'
    ]
  });
}

// EVERY tracker write goes through a client from here, which makes this the one
// place a non-production deployment can be stopped from touching the master
// spreadsheet. Gating the callers instead does not work and was the first
// attempt: `writebackEnabled()` guards the SOLD path, and intake's
// `appendTrackerUnits` — vendor drop-offs, purchase-invoice manifests — never
// consulted it at all. Same argument `decorate` makes for stripping cost at one
// boundary rather than at each page that forgets to.
//
// Reads pass through untouched: a staging deployment reading real inventory is
// exactly what you want it to do.
const SHEET_WRITE_METHODS = ['update', 'append', 'batchUpdate', 'batchClear', 'clear', 'batchClearByDataFilter', 'batchUpdateByDataFilter'];

function blockWrites(api, path) {
  for (const m of SHEET_WRITE_METHODS) {
    if (typeof api?.[m] !== 'function') continue;
    api[m] = async () => {
      const { reason } = outbound('tracker');
      throw new Error(
        `Refused to write to the master tracker (${path}.${m}): ${reason}. `
        + 'The tracker is the source of truth for the whole business and there is no safe copy to '
        + 'redirect to. Set ALLOW_REAL_OUTBOUND=yes-i-mean-it only if you genuinely intend this.'
      );
    };
  }
}

export async function sheetsClient() {
  const api = google.sheets({ version: 'v4', auth: await auth().getClient() });
  if (!outbound('tracker').allowed) {
    blockWrites(api.spreadsheets, 'spreadsheets');
    blockWrites(api.spreadsheets?.values, 'spreadsheets.values');
  }
  return api;
}

function trackerTab() {
  return process.env.GOOGLE_SHEETS_TAB || 'Main';
}

// Turn a 2D array of cell values into a CSV string (RFC4180 quoting), so the
// shared parseTrackerCsv can consume it unchanged.
function rowsToCsv(rows) {
  return (rows || [])
    .map((r) => (r || [])
      .map((cell) => {
        const s = cell == null ? '' : String(cell);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      })
      .join(','))
    .join('\n');
}

// Read the tracker's Main tab via the Sheets API and return it as CSV. Computed
// (formula) cells come back as their values. Needs Viewer access for the SA.
export async function trackerTabCsv() {
  const sheets = await sheetsClient();
  const tab = trackerTab();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sourceFileId(),
    range: tab,
    valueRenderOption: 'FORMATTED_VALUE',
    majorDimension: 'ROWS'
  });
  const rows = res.data.values || [];
  if (!rows.length) {
    throw new Error(`Tracker tab "${tab}" came back empty — check SHEET_ID and that the sheet is shared with the sync service account.`);
  }
  return rowsToCsv(rows);
}

// Tested-Working, priced units for the storefront catalog — WITH the parser's
// account of what it threw away.
//
// That account is the whole point. `parseTrackerCsv` drops a row that is marked
// Tested Working but has no usable price, and it does it in SILENCE. On
// 2026-09-10 that silence delisted 61 real units: the Settings tab's pricing
// tiers had been renamed, every row still carrying the old Condition label lost
// its Condition % and therefore its Suggested Sale Price, and the sync reported
// a cheerful "synced 65" while half the storefront went dark. The number that
// would have explained it existed the whole time and was discarded here.
export async function readAvailableReport() {
  return parseTrackerCsv(await trackerTabCsv());
}

export async function readAvailable() {
  const { units } = await readAvailableReport();
  return units;
}

// "Salvage For Parts Only" units (no price required) for the salvage workflow.
export async function readSalvage() {
  const { units } = parseTrackerCsv(await trackerTabCsv(), { status: 'salvage for parts only', requirePrice: false });
  return units;
}

// Legacy/optional write-back. NOT used for the .xlsx master (Sheets API can't write
// an uploaded .xlsx) — rs-sold-sync marks units Sold in the tracker instead.
// Left gated behind writebackEnabled() (off by default) so the payment path is untouched.
export async function writeSold(unitId, soldPrice) {
  const sheets = await sheetsClient();
  const id = sourceFileId();
  const tab = process.env.GOOGLE_SHEETS_TAB || 'Main';
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: id, range: `${tab}!B4:B500`
  });
  const idx = (data.values || []).findIndex((r) => r[0] === unitId);
  if (idx < 0) return false;
  const row = 4 + idx;
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      valueInputOption: 'USER_ENTERED',
      data: [
        { range: `${tab}!O${row}`, values: [['Sold']] },
        { range: `${tab}!X${row}`, values: [[soldPrice]] },
        { range: `${tab}!Y${row}`, values: [[new Date().toISOString().slice(0, 10)]] }
      ]
    }
  });
  return true;
}

// Sold write-back is opt-in: requires credentials AND SHEET_WRITEBACK=1 —
// AND a production deployment.
//
// THE MASTER TRACKER IS NOT IN THIS REPO AND IS THE SOURCE OF TRUTH FOR THE
// WHOLE BUSINESS. A staging or preview deployment shares the same
// GOOGLE_CREDENTIALS and SHEET_ID as production unless somebody remembers to
// give it different ones, so without this check the first staging deploy to
// process a test order would mark real units Sold in the real tracker — with
// a real Date Sold and a real Sold Price — and nothing would say so. There is
// no safe second spreadsheet to redirect that to, so it is refused outright.
//
// ALLOW_REAL_OUTBOUND=yes-i-mean-it overrides it for a deliberate local run.
export function writebackEnabled() {
  if (!(process.env.SHEET_WRITEBACK === '1' && sheetsConfigured())) return false;
  const gate = outbound('tracker');
  if (!gate.allowed) {
    console.warn(`tracker write-back refused — ${gate.reason}`);
    return false;
  }
  return true;
}

// ── Intake: append units & flip Status, in the tracker's Main tab ────────────
// We only ever WRITE the YELLOW (input) cells — Condition %, Suggested Price and
// Total Cost are formulas and are never written as values. New rows get those
// formulas copy-pasted from the template row instead (see MAIN_FORMULA_COLS),
// because a values write alone does not extend a table's formulas.
const colA1 = (i) => { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

// ── Main-tab formula columns ─────────────────────────────────────────────────
// A values write through the Sheets API does NOT extend a table's formulas the
// way a row typed in the UI does, so every row this app appends is born with all
// of its white (formula) cells empty. Two things break silently as a result:
//   * M/N (Condition %, Suggested Sale Price) — the unit has no price, so
//     parseTrackerCsv drops it and it never reaches the storefront;
//   * AF (AvailRank) — the tracker's own "Available Inventory" and
//     "Shopify Export" tabs INDEX/MATCH on this running counter, so a row with a
//     blank AF is invisible to them. That is what made the tracker report fewer
//     available units than the site was syncing.
// Column B (Item ID / SKU) is deliberately NOT in this list: the intake path
// writes real SKUs there as literal values and the sheet's own fill-down formula
// (lot number + sequence) would clobber them.
const MAIN_FORMULA_COLS = [
  12, 13,          // M Condition %              N Suggested Sale Price
  21, 22,          // V Labor Cost               W Total Cost
  25, 26, 27, 28,  // Z Days in Inventory  AA Profit  AB Margin %  AC Markup %
  31               // AF AvailRank — the "Available Inventory" tab's spine
];
// A..AF — the span carrying the Condition / Status / Tested? / Cleaned? /
// Repaired? dropdowns. API-appended rows fall outside the existing validation
// ranges, which matters because the storefront sync matches Status as the exact
// string "Tested Working" and a hand-typed variant silently delists the unit.
const MAIN_VALIDATION_SPAN = [0, 32];

// Resolve a tab's numeric sheetId — copyPaste addresses sheets by id, not name.
async function mainSheetId(sheets, tab) {
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: sourceFileId(),
    fields: 'sheets.properties(sheetId,title)'
  });
  const hit = (meta.data.sheets || []).find((s) => s.properties?.title === tab);
  if (!hit) throw new Error(`Tracker tab "${tab}" not found in the spreadsheet.`);
  return hit.properties.sheetId;
}

// [1,2,3,7,8] -> [[1,3],[7,8]] — collapse row numbers into contiguous runs so a
// repair spanning N scattered rows costs a handful of requests, not N.
function rowRuns(list) {
  const out = [];
  for (const n of [...new Set(list)].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

const copyPasteReq = (sheetId, templateRow, [from, to], c0, c1, pasteType) => ({
  copyPaste: {
    source: { sheetId, startRowIndex: templateRow - 1, endRowIndex: templateRow, startColumnIndex: c0, endColumnIndex: c1 },
    destination: { sheetId, startRowIndex: from - 1, endRowIndex: to, startColumnIndex: c0, endColumnIndex: c1 },
    pasteType
  }
});

// Carry the template row's formulas (and, for `validationRows`, its dropdowns)
// onto the given 1-based sheet rows. copyPaste tiles the one-row source across
// the destination and rewrites each relative reference per row — which is
// exactly what a plain values write cannot do.
// rowsByCol: { [columnIndex]: rowNumber[] }.
async function pasteMainFormulas(sheets, sheetId, templateRow, rowsByCol, validationRows = []) {
  const requests = [];
  for (const [col, rowList] of Object.entries(rowsByCol || {})) {
    const c = Number(col);
    for (const run of rowRuns(rowList)) requests.push(copyPasteReq(sheetId, templateRow, run, c, c + 1, 'PASTE_FORMULA'));
  }
  for (const run of rowRuns(validationRows)) {
    requests.push(copyPasteReq(sheetId, templateRow, run, MAIN_VALIDATION_SPAN[0], MAIN_VALIDATION_SPAN[1], 'PASTE_DATA_VALIDATION'));
  }
  if (!requests.length) return 0;
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: sourceFileId(), requestBody: { requests } });
  return requests.length;
}

// Backfill every formula cell that a past API append left empty, across all rows
// that hold a unit, and re-apply the dropdowns over the same rows. Idempotent and
// safe to re-run: an EMPTY cell is filled, a cell already holding a formula is
// left alone, and a cell holding a literal is treated as a deliberate manual
// override (a hand-typed Suggested Sale Price, for one) and preserved.
export async function repairTrackerFormulas() {
  const { sheets, sheetId, rows, headerIdx, idx, templateRow } = await loadMain({ render: 'FORMULA' });
  const at = (r, c) => String(r && r[c] != null ? r[c] : '').trim();

  let lastUnitRow = headerIdx;
  for (let i = headerIdx + 1; i < rows.length; i++) if (at(rows[i], idx.sku)) lastUnitRow = i;
  if (lastUnitRow <= headerIdx) return { rows: 0, cells: 0, requests: 0, unitRows: 0, byColumn: {} };

  const rowsByCol = {};
  const unitRows = [];
  for (let i = headerIdx + 1; i <= lastUnitRow; i++) {
    if (!at(rows[i], idx.sku)) continue; // never seed formulas onto an empty row
    unitRows.push(i + 1);
    for (const c of MAIN_FORMULA_COLS) {
      if (at(rows[i], c) !== '') continue;
      (rowsByCol[c] = rowsByCol[c] || []).push(i + 1);
    }
  }
  const requests = await pasteMainFormulas(sheets, sheetId, templateRow, rowsByCol, unitRows);
  const byColumn = {};
  let cells = 0;
  for (const [c, list] of Object.entries(rowsByCol)) { byColumn[colA1(Number(c))] = list.length; cells += list.length; }
  return {
    rows: new Set(Object.values(rowsByCol).flat()).size,
    cells,
    requests,
    unitRows: unitRows.length,
    byColumn
  };
}

// Read the Main tab and locate the header row + the columns we write/match.
// `render` maps to the API's valueRenderOption — pass 'FORMULA' to see which
// cells actually hold a formula (the default returns a formula's *result*, which
// makes an empty formula cell and a missing one indistinguishable).
async function loadMain({ render } = {}) {
  const sheets = await sheetsClient();
  const tab = trackerTab();
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sourceFileId(),
    range: tab,
    majorDimension: 'ROWS',
    ...(render ? { valueRenderOption: render } : {})
  });
  const rows = res.data.values || [];
  const headerIdx = rows.findIndex((r) => r.some((c) => /item id|sku/i.test(c || '')) && r.some((c) => /status/i.test(c || '')));
  if (headerIdx < 0) throw new Error('Could not find the tracker header row (need "Item ID / SKU" and "Status").');
  const header = rows[headerIdx].map((h) => (h || '').trim());
  const find = (re, notRe) => header.findIndex((h) => re.test(h) && (!notRe || !notRe.test(h)));
  const idx = {
    lot: find(/lot/i), sku: find(/item id|sku/i), category: find(/^category/i), make: find(/^make/i),
    model: find(/^model/i), description: find(/description/i), serial: find(/serial/i),
    vendor: find(/vendor|supplier/i), invoice: find(/invoice/i), dateReceived: find(/date received/i),
    retail: find(/retail/i), condition: find(/condition/i, /%/), status: find(/^status/i),
    cost: find(/cost of product/i), partsCost: find(/parts cost/i), totalCost: find(/total cost/i), soldPrice: find(/sold price/i), dateSold: find(/date sold/i),
    price: find(/suggested/i), conditionPct: find(/condition\s*%/i), notes: find(/tested notes/i),
    tested: find(/^tested\?/i), cleaned: find(/^cleaned\?/i), repaired: find(/^repaired\?/i)
  };
  // Formula/validation pastes address the tab by numeric sheetId, not by name.
  const sheetId = await mainSheetId(sheets, tab);
  return { sheets, tab, sheetId, rows, headerIdx, idx, templateRow: headerIdx + 2 };
}

// Every unit row on Main, as plain objects carrying their 1-based sheet row.
// For the stock reconciliation (lib/stock-reconcile.js), which has to see ALL of
// the tracker — untested, waiting for parts, sold — where the storefront sync
// only ever sees Tested Working.
export async function readTrackerRows() {
  const { rows, headerIdx, idx } = await loadMain();
  const at = (r, f) => (idx[f] >= 0 ? String(r[idx[f]] ?? '').trim() : '');
  const out = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const sku = at(r, 'sku');
    if (!sku) continue;
    out.push({
      row: i + 1, sku, lot: at(r, 'lot'), category: at(r, 'category'), make: at(r, 'make'),
      model: at(r, 'model'), description: at(r, 'description'), serial: at(r, 'serial'),
      vendor: at(r, 'vendor'), invoice: at(r, 'invoice'), dateReceived: at(r, 'dateReceived'),
      retail: at(r, 'retail'), condition: at(r, 'condition'), status: at(r, 'status'),
      cost: at(r, 'cost'), partsCost: at(r, 'partsCost'), totalCost: at(r, 'totalCost'),
      price: at(r, 'price'), notes: at(r, 'notes'), soldPrice: at(r, 'soldPrice'), dateSold: at(r, 'dateSold')
    });
  }
  return out;
}

// Set the Condition cell for units matched exactly by Item ID: [{ sku, condition }]. Only the intake words are
// accepted, because a condition the Settings tiers do not name leaves a unit with no price.
export async function setTrackerConditions(entries = []) {
  const wanted = new Map();
  for (const e of entries || []) {
    const sku = String(e?.sku || '').trim().toUpperCase();
    const condition = String(e?.condition || '').trim();
    if (!sku) continue;
    if (!INTAKE_CONDITIONS.includes(condition)) throw new Error(`"${condition}" is not a condition the tracker prices.`);
    wanted.set(sku, condition);
  }
  if (!wanted.size) return { written: 0, missing: [], unchanged: 0 };
  const rows = await readTrackerRows();
  const cells = [];
  const found = new Set();
  let unchanged = 0;
  for (const r of rows) {
    const key = r.sku.toUpperCase();
    if (!wanted.has(key) || found.has(key)) continue;
    found.add(key);
    if (r.condition === wanted.get(key)) unchanged++;
    else cells.push({ row: r.row, field: 'condition', value: wanted.get(key) });
  }
  const { written } = await writeTrackerCells(cells);
  return { written, unchanged, missing: [...wanted.keys()].filter((k) => !found.has(k)) };
}

// Write individual input cells by 1-based sheet row. cells = [{ row, field, value }].
// `field` is a key of loadMain's column map; an unknown field is skipped rather
// than guessed at. The caller is responsible for the row still being the unit it
// thinks it is — readTrackerRows and this should run in the same request.
export async function writeTrackerCells(cells = []) {
  const list = (cells || []).filter((c) => c && c.row > 0 && c.field);
  if (!list.length) return { written: 0 };
  const { sheets, tab, idx } = await loadMain();
  const data = [];
  for (const c of list) {
    if (!(idx[c.field] >= 0)) continue;
    data.push({ range: `${tab}!${colA1(idx[c.field])}${c.row}`, values: [[c.value == null ? '' : c.value]] });
  }
  if (!data.length) return { written: 0 };
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: sourceFileId(),
    requestBody: { valueInputOption: 'USER_ENTERED', data }
  });
  return { written: data.length };
}

// Mark a batch of units Sold by Item ID — Status='Sold', Sold Price, Date Sold.
// Columns are detected by header (robust to where the data starts). Best-effort:
// items not found are skipped. items = [{ sku, price }].
export async function writeSoldRows(items = []) {
  const list = (items || []).filter((it) => it && it.sku);
  if (!list.length) return { written: 0 };
  const { sheets, tab, rows, headerIdx, idx } = await loadMain();
  const today = new Date().toISOString().slice(0, 10);
  const data = [];
  const prior = {};
  let written = 0;
  for (const it of list) {
    let target = -1;
    for (let i = headerIdx + 1; i < rows.length; i++) if ((rows[i][idx.sku] || '').trim() === String(it.sku).trim()) { target = i; break; }
    if (target < 0) continue;
    const row = target + 1;
    // What it was before. Sold overwrites Untested, in cleaning, Tested Working --
    // whatever it says -- and a later reversal has to put THAT back.
    const was = String(rows[target][idx.status] || '').trim();
    if (was && !/^sold$/i.test(was)) prior[String(it.sku).trim()] = was;
    data.push({ range: `${tab}!${colA1(idx.status)}${row}`, values: [['Sold']] });
    if (idx.soldPrice >= 0 && it.price != null && it.price !== '') data.push({ range: `${tab}!${colA1(idx.soldPrice)}${row}`, values: [[it.price]] });
    // The date it FIRST sold stays: a deposit is the sale, and the final payment
    // weeks later must not move it.
    if (idx.dateSold >= 0 && !String(rows[target][idx.dateSold] || '').trim()) {
      data.push({ range: `${tab}!${colA1(idx.dateSold)}${row}`, values: [[it.dateSold || today]] });
    }
    written++;
  }
  if (!data.length) return { written: 0, prior };
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: sourceFileId(),
    requestBody: { valueInputOption: 'USER_ENTERED', data }
  });
  return { written, prior };
}

// Reverse a sale on the tracker: Status back to 'Tested Working', Sold Price and
// Date Sold cleared. writeSoldRows is one-directional, so without this a refunded
// unit stays "Sold" on the master sheet forever: it drops off the Available
// Inventory tab, and — worse — the next syncInventoryFromTracker run reads it as
// Sold and deactivates it on the storefront again, silently undoing the relist
// the refund just performed. Best-effort and idempotent; unmatched SKUs are
// skipped and reported so a miss is visible instead of passing as success.
export async function writeUnsoldRows(skus = [], { status = 'Tested Working', statusBySku = {} } = {}) {
  const list = [...new Set((skus || []).map((s) => String(s || '').trim()).filter(Boolean))];
  if (!list.length) return { written: 0, missing: [] };
  const { sheets, tab, rows, headerIdx, idx } = await loadMain();
  const data = [];
  const clear = [];
  const missing = [];
  let written = 0;
  for (const sku of list) {
    let target = -1;
    for (let i = headerIdx + 1; i < rows.length; i++) if ((rows[i][idx.sku] || '').trim() === sku) { target = i; break; }
    if (target < 0) { missing.push(sku); continue; }
    const row = target + 1;
    data.push({ range: `${tab}!${colA1(idx.status)}${row}`, values: [[statusBySku[sku] || status]] });
    // Truly empty the money/date cells rather than writing '' — the sheet's own
    // rollups distinguish a blank Date Sold from an empty string.
    if (idx.soldPrice >= 0) clear.push(`${tab}!${colA1(idx.soldPrice)}${row}`);
    if (idx.dateSold >= 0) clear.push(`${tab}!${colA1(idx.dateSold)}${row}`);
    written++;
  }
  if (clear.length) {
    await sheets.spreadsheets.values.batchClear({ spreadsheetId: sourceFileId(), requestBody: { ranges: clear } });
  }
  if (data.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data }
    });
  }
  return { written, missing };
}

// Update a unit's Cost of Product by Item ID (e.g. a consignment cost correction).
export async function setTrackerCost(sku, amount) {
  const { sheets, tab, rows, headerIdx, idx } = await loadMain();
  if (idx.cost < 0) throw new Error('No "Cost of Product" column found in the tracker.');
  let target = -1;
  for (let i = headerIdx + 1; i < rows.length; i++) if ((rows[i][idx.sku] || '').trim() === String(sku).trim()) { target = i; break; }
  if (target < 0) throw new Error(`Unit ${sku} not found in the tracker.`);
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: sourceFileId(),
    requestBody: { valueInputOption: 'USER_ENTERED', data: [{ range: `${tab}!${colA1(idx.cost)}${target + 1}`, values: [[amount]] }] }
  });
  return { sku, cost: amount };
}

// Write (or restore) one unit's Suggested Sale Price cell, matched by Item ID. `content` is a number
// (a typed price) or a string starting with "=" (a formula being put back). Returns what the cell held
// BEFORE, as FORMULA-rendered text, so the caller can keep the original and restore it later. Used by
// the Pricing screen so a price changed there reaches the tracker as well as the site.
export async function writeTrackerPriceCells(entries = []) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.sku);
  if (!list.length) return [];
  // The Item ID column is itself a formula on some rows, so SKUs are matched against the RENDERED
  // values, and the price cell is read as a FORMULA (so the original can be kept and restored).
  const v = await loadMain();
  const f = await loadMain({ render: 'FORMULA' });
  const { sheets, tab, headerIdx, idx } = f;
  if (idx.price < 0) throw new Error('No "Suggested Sale Price" column found in the tracker.');
  const rowOf = new Map();
  for (let i = headerIdx + 1; i < v.rows.length; i++) {
    const k = String((v.rows[i] || [])[idx.sku] ?? '').trim().toUpperCase();
    if (k && !rowOf.has(k)) rowOf.set(k, i);        // first row wins, as every reader of this sheet does
  }
  // All or nothing: a SKU the sheet does not have stops the whole write before anything is touched.
  const missing = list.filter((e) => !rowOf.has(String(e.sku).trim().toUpperCase())).map((e) => e.sku);
  if (missing.length) throw new Error(`Not found in the tracker: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}.`);
  const col = colA1(idx.price);
  const data = []; const out = [];
  for (const e of list) {
    const i = rowOf.get(String(e.sku).trim().toUpperCase());
    out.push({ sku: e.sku, before: String((f.rows[i] || [])[idx.price] ?? ''), row: i + 1 });
    data.push({ range: `${tab}!${col}${i + 1}`, values: [[e.content]] });
  }
  for (let k = 0; k < data.length; k += 200) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data: data.slice(k, k + 200) }
    });
  }
  return out;
}

export async function writeTrackerPriceCell(sku, content) {
  const [r] = await writeTrackerPriceCells([{ sku, content }]);
  return r;
}

// Correct which purchase invoice a unit came in on — the Invoice cell, and
// optionally the Lot and Vendor beside it. Nothing else could reach those cells.
//
// `fillWaitingRows` only ever writes a row that still says NEEDS INVOICE, which
// is the row that has never been told anything. The case this exists for is the
// opposite: a lot RS Ops booked in by hand, whose Invoice cell already carries a
// note somebody typed, and whose real invoice number turned up afterwards. On
// 2026-09-29 that was 21 Bertazzoni and Fulgor Milano ranges booked as
// SS-12345678 whose invoice is PS-INV117078 — and with no way to write that
// cell, `unitsOnInvoice` counted ZERO units against a $15,000 invoice, so the
// cost check that exists to catch a wrong figure had nothing to check.
//
// Deliberately narrow: it moves NO money. Cost, retail, condition and status are
// not writable here — a cell left out is left alone, never blanked, so this can
// never quietly empty a row it was pointed at by mistake.
export async function setTrackerInvoice(entries = [], { force = false } = {}) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.sku);
  if (!list.length) return { written: 0, updated: [], missing: [], refused: [] };
  const { sheets, tab, rows, headerIdx, idx } = await loadMain();
  if (idx.invoice < 0) throw new Error('No "Invoice" column found in the tracker.');

  const rowOf = new Map();
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const sku = String((rows[i] || [])[idx.sku] ?? '').trim().toUpperCase();
    // First row wins, exactly as every other reader of this sheet does.
    if (sku && !rowOf.has(sku)) rowOf.set(sku, i);
  }

  const data = [], updated = [], missing = [], refused = [];
  for (const e of list) {
    const key = String(e.sku).trim().toUpperCase();
    const i = rowOf.get(key);
    if (i === undefined) { missing.push(e.sku); continue; }
    const cell = String((rows[i] || [])[idx.invoice] ?? '').trim();
    // A cell already naming a DIFFERENT invoice is another delivery's paperwork.
    // Overwriting it moves that invoice's stock onto this one silently, which is
    // how the S-ORD115612 / PS-INV116968 tangle happened. Same reasoning as
    // `pointsElsewhere`: refuse, name it, and let a person decide.
    const blocked = force ? '' : invoiceCellBlocked(cell, e.invoice);
    if (blocked) { refused.push({ sku: e.sku, row: i + 1, reason: blocked }); continue; }
    const put = (field, value) => {
      if (value == null || value === '') return;
      if (idx[field] < 0) return;
      data.push({ range: `${tab}!${colA1(idx[field])}${i + 1}`, values: [[value]] });
    };
    put('invoice', e.invoice);
    put('lot', e.lot);
    put('vendor', e.vendor);
    updated.push({ sku: e.sku, row: i + 1, was: cell, invoice: e.invoice ?? null, lot: e.lot ?? null });
  }
  if (data.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data }
    });
  }
  return { written: data.length, updated, missing, refused };
}

// ── Vendor uplift in the Suggested Sale Price formula ───────────────────────
// Puts the vendor's price uplift (CONSIGNMENT_VENDOR_UPLIFT_PCT) into the
// sheet's own Suggested Sale Price formula, so the figure on the tracker is the
// figure the site charges. It WRAPS each row's existing formula
// (lib/vendor-formula.js) so it can be undone exactly, and it only ever touches
// that one column. A cell holding a typed value is a deliberate override and is
// left alone, as repairTrackerFormulas does.
//
// `dryRun` (the default) changes nothing and says what it would do. `revert`
// unwraps what this wrote.
export async function applyVendorUpliftToTracker({ dryRun = true, revert = false, vendorKey = 'abi' } = {}) {
  const pct = CONSIGNMENT_VENDOR_UPLIFT_PCT[vendorKey];
  if (!pct) throw new Error(`No uplift is configured for "${vendorKey}".`);
  const factor = String(Number((1 + pct / 100).toFixed(4)));
  const { sheets, tab, rows, headerIdx, idx } = await loadMain({ render: 'FORMULA' });
  if (idx.price < 0 || idx.vendor < 0 || idx.sku < 0) throw new Error('Could not find the SKU, Vendor and Suggested Sale Price columns.');

  const col = colA1(idx.price);
  const data = [];
  const out = { dryRun, revert, vendorKey, factor, unitRows: 0, willChange: 0, alreadyDone: 0, typedValues: 0, vendorRows: 0, sample: [], written: 0 };
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const sku = String(r[idx.sku] ?? '').trim();
    if (!sku) continue;
    out.unitRows++;
    const isVendor = String(r[idx.vendor] ?? '').trim().toLowerCase() === vendorKey;
    if (isVendor) out.vendorRows++;
    const cell = String(r[idx.price] ?? '').trim();
    if (!cell.startsWith('=')) { out.typedValues++; continue; }
    const { inner, rewrap } = peelLikeNew(cell, idx, i + 1);
    const changed = revert
      ? unwrapPriceFormula(inner)
      : (isWrapped(inner) ? null : wrapPriceFormula(inner, { vendorCell: `${colA1(idx.vendor)}${i + 1}`, vendorKey, factor }));
    const next = changed ? rewrap(changed) : null;
    if (!next) { if (!revert && isWrapped(inner)) out.alreadyDone++; continue; }
    out.willChange++;
    if (out.sample.length < 3 || (isVendor && out.sample.length < 6)) out.sample.push({ row: i + 1, sku, before: cell, after: next });
    data.push({ range: `${tab}!${col}${i + 1}`, values: [[next]] });
  }
  if (dryRun || !data.length) return out;
  if (data.length > 2000) throw new Error(`Refusing to rewrite ${data.length} cells in one go.`);
  for (let k = 0; k < data.length; k += 200) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data: data.slice(k, k + 200) }
    });
  }
  out.written = data.length;
  return out;
}

// ── The retail-percentage rule in the Suggested Sale Price formula ──────────
// Abi's rows are priced at a share of RETAIL by condition (VENDOR_LIST_RULES),
// replacing the x1.2 wrapper above. WRAPS each row's formula (undoable exactly;
// `revert` restores the original). A cell holding a typed value is left alone,
// and an Abi row that has one is LISTED with what the rule says, because a typed
// price is where an above-retail figure hides. By default ONLY the vendor's own
// rows are rewritten (`allRows` also wraps every other row, so a vendor row added
// later is covered; the site prices it correctly from the rule either way). `fixTyped` writes the rule's
// figure over those typed Abi prices. `dryRun` (default) writes nothing.
export async function applyVendorListRuleToTracker({ dryRun = true, revert = false, vendorKey = 'abi', fixTyped = false, allRows = false, rows = null } = {}) {
  // `rows` (sheet row numbers) limits the run to those rows, whoever the vendor is: that is how the
  // template row new units copy gets the rule.
  const picked = Array.isArray(rows) && rows.length ? new Set(rows.map(Number)) : null;
  const rule = VENDOR_LIST_RULES[vendorKey];
  if (!rule) throw new Error(`No pricing rule is configured for "${vendorKey}".`);
  const rates = { nib: rule['New in Box'], nob: rule['New Open Box'], refurb: rule['Refurbished'] };
  const f = await loadMain({ render: 'FORMULA' });
  const v = await loadMain();
  const { sheets, tab, headerIdx, idx } = f;
  if (idx.price < 0 || idx.vendor < 0 || idx.sku < 0 || idx.retail < 0 || idx.condition < 0) {
    throw new Error('Could not find the SKU, Vendor, Retail, Condition and Suggested Sale Price columns.');
  }
  const num = (x) => { const n = parseFloat(String(x ?? '').replace(/[$,%\s]/g, '')); return Number.isFinite(n) ? n : null; };
  const mapped = (c) => (/scratch/i.test(c) ? 'New Scratch & Dent' : /^used$/i.test(c) ? 'Refurbished' : String(c || '').trim());
  const col = colA1(idx.price);
  const data = [];
  const out = { dryRun, revert, vendorKey, rates, unitRows: 0, vendorRows: 0, willChange: 0, alreadyDone: 0, typedValues: 0, sample: [], vendorRowsReport: [], written: 0 };
  for (let i = headerIdx + 1; i < f.rows.length; i++) {
    const r = f.rows[i] || [];
    const vr = v.rows[i] || [];
    const sku = String(r[idx.sku] ?? '').trim();
    if (!sku) continue;
    out.unitRows++;
    const isVendor = String(r[idx.vendor] ?? '').trim().toLowerCase() === vendorKey;
    const n = i + 1;
    if (picked && !picked.has(n)) continue;
    const opts = { vendorCell: `${colA1(idx.vendor)}${n}`, retailCell: `${colA1(idx.retail)}${n}`, condCell: `${colA1(idx.condition)}${n}`, vendorKey, rates };
    const cell = String(r[idx.price] ?? '').trim();
    const cond = mapped(String(vr[idx.condition] ?? ''));
    const retail = num(vr[idx.retail]);
    const current = num(vr[idx.price]);
    const expected = isVendor ? vendorListPrice(current || 0, retail, vendorKey, cond) : null;
    if (isVendor) {
      out.vendorRows++;
      out.vendorRowsReport.push({ row: n, sku, condition: cond, retail, current, expected, typed: !!cell && !cell.startsWith('='), aboveRetail: !!(retail && current > retail) });
    }
    if (!cell.startsWith('=')) {
      out.typedValues++;
      if (fixTyped && !revert && isVendor && expected != null && retail > 0 && rule[cond] && Math.abs((current || 0) - expected) > 0.005) {
        out.willChange++;
        data.push({ range: `${tab}!${col}${n}`, values: [[expected]] });
      }
      continue;
    }
    if (!revert && !isVendor && !allRows && !picked) continue;
    const { inner, rewrap } = peelLikeNew(cell, idx, n);
    // An old +20% wrapper buried under other layers is swapped in place; a rule already there at any
    // depth is left alone, or the cell would be wrapped twice.
    const upgraded = revert ? null : upgradeLegacyUplift(cell, opts);
    const done = !revert && !upgraded && hasListRule(cell, opts);
    const changed = upgraded || done ? null : revert
      ? unwrapListFormula(inner, opts)
      : wrapListFormula(inner, opts);
    const next = upgraded || (changed ? rewrap(changed) : null);
    if (!next) { if (done) out.alreadyDone++; continue; }
    out.willChange++;
    if (out.sample.length < 3 || (isVendor && out.sample.length < 6)) out.sample.push({ row: n, sku, before: cell, after: next });
    data.push({ range: `${tab}!${col}${n}`, values: [[next]] });
  }
  if (dryRun || !data.length) return out;
  if (data.length > 2000) throw new Error(`Refusing to rewrite ${data.length} cells in one go.`);
  for (let k = 0; k < data.length; k += 200) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data: data.slice(k, k + 200) }
    });
  }
  out.written = data.length;
  return out;
}

// ── GA/GB New Scratch & Dent bump, in the sheet (owner, 2026-11-19) ──────────
// The Main tab has no grade column, so RS Ops's grades are written to a "Grades"
// tab (SKU | Grade) and the Suggested Sale Price formula is wrapped to look them
// up (lib/grade-formula.js). The website prices from Retail x Condition % plus the
// same 5 points (lib/grade-pricing.js), so the sheet's figure is for people.
export async function writeGradesTab(grades, { create = false } = {}) {
  const sheets = await sheetsClient();
  const id = sourceFileId();
  const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties(sheetId,title)' });
  const exists = (meta.data.sheets || []).some((s) => s.properties?.title === GRADES_TAB);
  if (!exists) {
    if (!create) return { written: 0, skipped: 'no Grades tab' };
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title: GRADES_TAB } } }] } });
  }
  const rows = [['SKU', 'Grade'], ...Object.entries(grades || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v])];
  await sheets.spreadsheets.values.clear({ spreadsheetId: id, range: `${GRADES_TAB}!A:B` });
  await sheets.spreadsheets.values.update({
    spreadsheetId: id, range: `${GRADES_TAB}!A1`, valueInputOption: 'RAW', requestBody: { values: rows }
  });
  return { written: rows.length - 1 };
}

export async function applyGradePricingToTracker({ grades, dryRun = true, revert = false } = {}) {
  const f = await loadMain({ render: 'FORMULA' });
  const { tab, headerIdx, idx } = f;
  if (idx.price < 0 || idx.sku < 0 || idx.retail < 0 || idx.condition < 0) {
    throw new Error('Could not find the SKU, Retail, Condition and Suggested Sale Price columns.');
  }
  const col = colA1(idx.price);
  const data = [];
  const out = { dryRun, revert, unitRows: 0, willChange: 0, alreadyDone: 0, typedValues: 0, gradesWritten: 0, sample: [], written: 0 };
  for (let i = headerIdx + 1; i < f.rows.length; i++) {
    const r = f.rows[i] || [];
    const sku = String(r[idx.sku] ?? '').trim();
    if (!sku) continue;
    out.unitRows++;
    const n = i + 1;
    const opts = { skuCell: `${colA1(idx.sku)}${n}`, retailCell: `${colA1(idx.retail)}${n}`, condCell: `${colA1(idx.condition)}${n}` };
    const cell = String(r[idx.price] ?? '').trim();
    if (!cell.startsWith('=')) { out.typedValues++; continue; }
    const { inner, rewrap } = peelLikeNew(cell, idx, n);
    const already = unwrapGradeFormula(inner, opts) != null;
    const changed = revert ? unwrapGradeFormula(inner, opts) : (already ? null : wrapGradeFormula(inner, opts));
    const next = changed ? rewrap(changed) : null;
    if (!next) { if (!revert && already) out.alreadyDone++; continue; }
    out.willChange++;
    if (out.sample.length < 3) out.sample.push({ row: n, sku, before: cell, after: next });
    data.push({ range: `${tab}!${col}${n}`, values: [[next]] });
  }
  if (dryRun) return out;
  if (data.length > 2000) throw new Error(`Refusing to rewrite ${data.length} cells in one go.`);
  // The Grades tab goes first: a wrapped formula with no tab to look in would
  // read as "no grade" everywhere, which is safe (the original price) but useless.
  if (!revert) out.gradesWritten = (await writeGradesTab(grades, { create: true })).written;
  for (let k = 0; k < data.length; k += 200) {
    await f.sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data: data.slice(k, k + 200) }
    });
  }
  out.written = data.length;
  return out;
}

// ── Like New: a flat share of retail, in the sheet (owner, 2026-11-26) ──────
// Two things, both idempotent. (1) The Settings tab gets a "Like New" tier in
// BOTH price tables (row 10, inside the ranges the Condition % formula and the
// Condition dropdown already read). (2) Each Suggested Sale Price formula is
// wrapped so a Like New row reads Retail x Condition % with no under-$1,000
// floor (lib/like-new-formula.js). `revert` takes the wrapper off; it leaves the
// Settings tier, because rows may still be labelled Like New. `dryRun` (default)
// writes nothing.
const likeNewOpts = (idx, n) => ({
  condCell: `${colA1(idx.condition)}${n}`, retailCell: `${colA1(idx.retail)}${n}`, pctCell: `${colA1(idx.conditionPct)}${n}`
});

// The other formula actions work UNDER this layer: take it off, hand back a way
// to put it on again.
function peelLikeNew(cell, idx, n) {
  const opts = likeNewOpts(idx, n);
  const inner = idx.condition >= 0 && idx.retail >= 0 && idx.conditionPct >= 0 ? unwrapLikeNewFormula(cell, opts) : null;
  return inner == null
    ? { inner: cell, rewrap: (f) => f }
    : { inner, rewrap: (f) => wrapLikeNewFormula(f, opts) };
}

async function likeNewTier(sheets, { dryRun }) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: sourceFileId(), range: 'Settings!A6:E10', valueRenderOption: 'UNFORMATTED_VALUE'
  });
  const rows = res.data.values || [];
  const at = (r, c) => String(rows[r]?.[c] ?? '').trim();
  const has = (c) => rows.some((r) => String(r?.[c] ?? '').trim().toLowerCase() === LIKE_NEW.toLowerCase());
  const data = [];
  const row10 = 4; // zero-based offset of sheet row 10 in A6:E10
  for (const [col, pair] of [[0, 'A10:B10'], [3, 'D10:E10']]) {
    if (has(col)) continue;
    if (at(row10, col) || at(row10, col + 1)) throw new Error(`Settings!${pair} is not empty — add the "${LIKE_NEW}" tier by hand.`);
    data.push({ range: `Settings!${pair}`, values: [[LIKE_NEW, LIKE_NEW_PCT / 100]] });
  }
  if (data.length && !dryRun) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(), requestBody: { valueInputOption: 'RAW', data }
    });
  }
  return { added: data.map((d) => d.range) };
}

export async function applyLikeNewRuleToTracker({ dryRun = true, revert = false } = {}) {
  const f = await loadMain({ render: 'FORMULA' });
  const { sheets, tab, headerIdx, idx } = f;
  if (idx.price < 0 || idx.sku < 0 || idx.retail < 0 || idx.condition < 0 || idx.conditionPct < 0) {
    throw new Error('Could not find the SKU, Retail, Condition, Condition % and Suggested Sale Price columns.');
  }
  const col = colA1(idx.price);
  const data = [];
  const out = { dryRun, revert, unitRows: 0, willChange: 0, alreadyDone: 0, typedValues: 0, tier: null, sample: [], written: 0 };
  // The tier goes first: a Like New row with no tier has no Condition %.
  if (!revert) out.tier = await likeNewTier(sheets, { dryRun });
  for (let i = headerIdx + 1; i < f.rows.length; i++) {
    const r = f.rows[i] || [];
    const sku = String(r[idx.sku] ?? '').trim();
    if (!sku) continue;
    out.unitRows++;
    const n = i + 1;
    const opts = likeNewOpts(idx, n);
    const cell = String(r[idx.price] ?? '').trim();
    if (!cell.startsWith('=')) { out.typedValues++; continue; }
    const already = unwrapLikeNewFormula(cell, opts) != null;
    const next = revert ? unwrapLikeNewFormula(cell, opts) : (already ? null : wrapLikeNewFormula(cell, opts));
    if (!next) { if (!revert && already) out.alreadyDone++; continue; }
    out.willChange++;
    if (out.sample.length < 3) out.sample.push({ row: n, sku, before: cell, after: next });
    data.push({ range: `${tab}!${col}${n}`, values: [[next]] });
  }
  if (dryRun || !data.length) return out;
  if (data.length > 2000) throw new Error(`Refusing to rewrite ${data.length} cells in one go.`);
  for (let k = 0; k < data.length; k += 200) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data: data.slice(k, k + 200) }
    });
  }
  out.written = data.length;
  return out;
}

// ── Read-only: the Suggested Sale Price cells somebody TYPED over the formula ──
// A typed value is a deliberate override (applyVendorUpliftToTracker leaves it
// alone), so nothing else checks it. This lists every one and tests it against
// the owner's rules: never under cost; a vendor drop-off never under cost +
// CONSIGNMENT_MIN_MARGIN_PCT; a vendor's units carry their uplift; and the
// price follows Retail x Condition %. READ ONLY: it writes nothing.
export async function typedPriceReport() {
  const f = await loadMain({ render: 'FORMULA' });
  const v = await loadMain();
  const { rows: frows, headerIdx, idx } = f;
  const vrows = v.rows;
  const num = (x) => { const n = parseFloat(String(x ?? '').replace(/[$,%\s]/g, '')); return Number.isFinite(n) ? n : null; };
  const costIdx = (() => { const h = (vrows[headerIdx] || []).map((c) => String(c || '').trim()); return h.findIndex((c) => /total cost/i.test(c)); })();
  const pctIdx = (() => { const h = (vrows[headerIdx] || []).map((c) => String(c || '').trim()); return h.findIndex((c) => /condition\s*%/i.test(c)); })();
  const out = { typedCount: 0, rows: [], flagged: 0, byFlag: {} };
  for (let i = headerIdx + 1; i < frows.length; i++) {
    const fr = frows[i] || [];
    const vr = vrows[i] || [];
    const sku = String(vr[idx.sku] ?? '').trim();
    if (!sku) continue;
    const cell = String(fr[idx.price] ?? '').trim();
    if (!cell || cell.startsWith('=')) continue;
    out.typedCount++;
    const price = num(vr[idx.price]);
    const retail = num(vr[idx.retail]);
    const pct = pctIdx >= 0 ? num(vr[pctIdx]) : null;
    const cost = costIdx >= 0 ? num(vr[costIdx]) : null;
    const vendor = String(vr[idx.vendor] ?? '').trim();
    const status = String(vr[idx.status] ?? '').trim();
    const isAbi = vendor.toLowerCase() === 'abi';
    const consigned = isAbi || /^VD-/i.test(sku);
    const computed = retail && pct ? Math.round(retail * (pct / 100) * 100) / 100 : null;
    const condLabel = (c) => (/scratch/i.test(c) ? 'New Scratch & Dent' : /^used$/i.test(c) ? 'Refurbished' : String(c || '').trim());
    const condIdx2 = (() => { const h = (vrows[headerIdx] || []).map((c) => String(c || '').trim()); return h.findIndex((c) => /condition/i.test(c) && !/%/.test(c)); })();
    const expected = isAbi ? vendorListPrice(computed || 0, retail, 'abi', condLabel(vr[condIdx2])) || computed : computed;
    const flags = [];
    if (price != null && cost > 0 && price < cost) flags.push('UNDER COST');
    if (price != null && cost > 0 && consigned && price < Math.ceil(cost * 1.2)) flags.push('UNDER COST + 20%');
    if (isAbi && expected != null && price != null && Math.abs(price - expected) > 0.02) flags.push('ABI NOT AT ITS LIST RULE');
    if (expected != null && price != null && Math.abs(price - expected) / expected > 0.02) flags.push('DIFFERS FROM RETAIL x CONDITION %');
    if (price != null && retail && price > retail) flags.push('ABOVE RETAIL');
    if (price == null || price <= 0) flags.push('NO USABLE PRICE');
    if (flags.length) out.flagged++;
    for (const fl of flags) out.byFlag[fl] = (out.byFlag[fl] || 0) + 1;
    out.rows.push({ row: i + 1, sku, vendor, status, price, retail, pct, cost, expected, flags });
  }
  return out;
}

// Correct what an appliance IS — model, make, description, category, serial.
//
// Separate from `setTrackerInvoice` above because it answers a different
// question. That one says which invoice paid for a unit; this one says what the
// unit is. Nothing could write these either, and a wrong model is not cosmetic:
// `modelsMatch` is what pairs a supplier's invoice line to a row already on the
// tracker, so a typo means the next invoice for that appliance matches nothing
// and adds it a SECOND time. Two rows of the Bertazzoni lot were recorded as
// models that do not exist (`F8PGR366S2`, `F6PDF366S2`) and two of PS-INV117057
// as `MRU217BST` / `MTE52M2BGG`; all four had to be worked around by hand.
//
// It writes ONLY identity. Cost, retail, condition, status, sold price and the
// invoice are all unreachable from here — correcting what a machine is must
// never be able to move money or put something on sale. A field left out is
// left alone, never blanked.
export async function correctTrackerUnit(entries = []) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.sku);
  if (!list.length) return { written: 0, updated: [], missing: [] };
  const { sheets, tab, rows, headerIdx, idx } = await loadMain();

  const rowOf = new Map();
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const sku = String((rows[i] || [])[idx.sku] ?? '').trim().toUpperCase();
    if (sku && !rowOf.has(sku)) rowOf.set(sku, i);
  }

  const FIELDS = ['model', 'make', 'description', 'category', 'serial'];
  const data = [], updated = [], missing = [];
  for (const e of list) {
    const i = rowOf.get(String(e.sku).trim().toUpperCase());
    if (i === undefined) { missing.push(e.sku); continue; }
    const was = {}, now = {};
    for (const f of FIELDS) {
      if (e[f] == null || e[f] === '') continue;
      if (idx[f] < 0) continue;
      const current = String((rows[i] || [])[idx[f]] ?? '').trim();
      if (current === String(e[f]).trim()) continue;
      was[f] = current; now[f] = e[f];
      data.push({ range: `${tab}!${colA1(idx[f])}${i + 1}`, values: [[e[f]]] });
    }
    if (Object.keys(now).length) updated.push({ sku: e.sku, row: i + 1, was, now });
  }
  if (data.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data }
    });
  }
  return { written: data.length, updated, missing };
}

// Append a unit as a new row of yellow cells, Status defaulting to 'Untested'
// (so it stays off the storefront until tested-working). Returns the row number.
export async function appendTrackerUnit(u = {}) {
  const { created } = await appendTrackerUnits([u]);
  return created[0];
}

// The highest NNN already used as `<base>-NNN` on the Main tab (0 if none), so
// a second commit against the same order number carries on the sequence.
export async function highestSkuNumber(base) {
  const prefix = `${String(base || '').trim()}-`.toUpperCase();
  if (prefix === '-') return 0;
  const { rows, headerIdx, idx } = await loadMain();
  let max = 0;
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const sku = (rows[i][idx.sku] || '').trim().toUpperCase();
    if (!sku.startsWith(prefix)) continue;
    const n = sku.slice(prefix.length);
    if (/^\d+$/.test(n)) max = Math.max(max, Number(n));
  }
  return max;
}

// Append many units with ONE sheet read + ONE batched write. Going through
// appendTrackerUnit re-reads the whole grid per row, so committing a 60-line
// purchase invoice that way takes 60+ round-trips and times out the request.
export async function appendTrackerUnits(units = []) {
  const list = (Array.isArray(units) ? units : []).filter(Boolean);
  if (!list.length) return { created: [] };
  const { sheets, tab, sheetId, rows, headerIdx, idx, templateRow } = await loadMain();
  // SKU is the key everything downstream matches on — the storefront sync, RS Ops,
  // Sold write-back — and every one of them takes the FIRST row it finds. A second
  // row with the same SKU is never an error anywhere; it is simply invisible. Now
  // that invoice SKUs come from the order number rather than a clock, refuse it here.
  const taken = new Set();
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const s = (rows[i][idx.sku] || '').trim().toUpperCase();
    if (s) taken.add(s);
  }
  const clash = list.map((u) => String(u.sku || '').trim()).filter((s) => s && taken.has(s.toUpperCase()));
  if (clash.length) {
    throw new Error(`Already in the tracker: ${clash.slice(0, 5).join(', ')}${clash.length > 5 ? ` and ${clash.length - 5} more` : ''} — nothing was added.`);
  }
  let last = headerIdx;
  for (let i = headerIdx + 1; i < rows.length; i++) if ((rows[i][idx.sku] || '').trim()) last = i;
  let row = last + 2; // 1-based sheet row just after the last filled unit
  const firstRow = row;
  const today = new Date().toISOString().slice(0, 10);
  const data = [];
  const created = [];
  for (const u of list) {
    const set = {
      lot: u.lot, sku: u.sku, category: u.category, make: u.make, model: u.model,
      description: u.description || [u.make, u.model].filter(Boolean).join(' '),
      serial: u.serial, vendor: u.vendor, invoice: u.invoice,
      dateReceived: u.dateReceived || today,
      // No Status/Condition default here. Both columns are RS Ops's to write, and
      // an invoice inventing a status is how a unit ends up described by the
      // paperwork instead of by the machine.
      retail: u.retail, condition: u.condition, status: u.status, cost: u.cost,
      // A typed selling price (addNewStock) replaces the Suggested Sale Price formula.
      price: u.price,
      // Only a unit booked in AFTER it sold carries these (addSoldUnits).
      soldPrice: u.soldPrice, dateSold: u.dateSold,
      notes: u.notes
    };
    for (const [field, val] of Object.entries(set)) {
      if (val === undefined || val === null || val === '') continue;
      if (idx[field] < 0) continue;
      data.push({ range: `${tab}!${colA1(idx[field])}${row}`, values: [[val]] });
    }
    created.push({ sku: set.sku, row });
    row++;
  }
  // Seed the formula columns and the dropdowns on the new rows BEFORE the values
  // land, so the row is a complete table row rather than a bare set of inputs.
  // Without this a value-only append leaves Condition %/Suggested Sale Price
  // empty (the unit gets no price and the storefront sync silently skips it) and
  // AvailRank empty (the tracker's own "Available Inventory" tab can't see it, so
  // the sheet under-reports what is in stock). Best-effort: if the paste fails the
  // append still goes through and repairTrackerFormulas() can backfill it.
  const newRows = [];
  for (let r = firstRow; r < row; r++) newRows.push(r);
  const rowsByCol = {};
  for (const c of MAIN_FORMULA_COLS) rowsByCol[c] = newRows;
  try {
    await pasteMainFormulas(sheets, sheetId, templateRow, rowsByCol, newRows);
  } catch (e) {
    console.error('tracker formula seed failed (rows appended without formulas)', e?.message || e);
  }
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: sourceFileId(),
    requestBody: { valueInputOption: 'USER_ENTERED', data }
  });
  return { created };
}

// Flip a unit's Status (and optionally Condition) by its Item ID / SKU.
export async function setTrackerStatus(sku, opts = {}) {
  const [only] = await setTrackerStatuses([{ sku, ...opts }]);
  return only;
}

// Condition and Status belong to RS Ops — it is the only thing that ever tests,
// repairs or grades a machine, so it is the only thing that should be writing
// what state that machine is in. Everything else about a unit comes off the
// invoice; these two columns come from the floor.
//
// `clearCondition` writes an EMPTY condition on purpose. A plain falsy condition
// is skipped (so a status-only update leaves the graded value alone), but an
// untested unit that somehow has a condition sitting in it needs that value
// gone: a stale "New Open Box" on an untested machine is a wrong price waiting
// for someone to flip the status by hand.
//
// Batched because a 60-line invoice would otherwise cost 60 full sheet reads.
export async function setTrackerStatuses(items = []) {
  const list = (Array.isArray(items) ? items : []).filter((i) => i && i.sku);
  if (!list.length) return [];
  const { sheets, tab, rows, headerIdx, idx } = await loadMain();
  const rowBySku = new Map();
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const sku = (rows[i][idx.sku] || '').trim();
    if (sku && !rowBySku.has(sku)) rowBySku.set(sku, i + 1);
  }
  const data = [];
  const out = [];
  for (const item of list) {
    const sku = String(item.sku).trim();
    const row = rowBySku.get(sku);
    if (!row) { out.push({ sku, changed: false, error: 'not in the tracker' }); continue; }
    let changed = false;
    if (item.status) {
      data.push({ range: `${tab}!${colA1(idx.status)}${row}`, values: [[item.status]] });
      changed = true;
    }
    if (idx.condition >= 0 && (item.condition || item.clearCondition)) {
      data.push({ range: `${tab}!${colA1(idx.condition)}${row}`, values: [[item.condition || '']] });
      changed = true;
    }
    out.push({ sku, changed });
  }
  if (data.length) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: sourceFileId(),
      requestBody: { valueInputOption: 'USER_ENTERED', data }
    });
  }
  const missing = out.filter((o) => o.error);
  if (missing.length === out.length) throw new Error(`Not in the tracker: ${missing.map((m) => m.sku).join(', ')}`);
  return out;
}

// Units at a given Status (no price required) — used to list pending intake.
export async function readByStatus(status) {
  const { units } = parseTrackerCsv(await trackerTabCsv(), { status, requirePrice: false });
  return units;
}

// ── "Returned to Vendor" (owner, 2026-11-30) ────────────────────────────────
// Adds the status to the Settings list and the Main Status dropdown, and keeps a
// returned unit's Cost of Product out of Total Cost and the Lots Overview sums
// (lib/returned-formula.js). Only recognised formulas are rewritten; a typed
// cell is left alone. `dryRun` (default) writes nothing.
const STATUS_LIST_FIRST = 18;
export async function applyReturnedStatusToTracker({ dryRun = true } = {}) {
  const f = await loadMain({ render: 'FORMULA' });
  const { sheets, tab, headerIdx, idx } = f;
  if (idx.sku < 0 || idx.cost < 0 || idx.totalCost < 0 || idx.status < 0) {
    throw new Error('Could not find the SKU, Cost, Total Cost and Status columns.');
  }
  const id = sourceFileId();
  const out = { dryRun, statusAdded: null, dropdownRows: 0, totalCost: 0, lotSums: 0, written: 0 };
  const data = [];

  // 1. The list behind the dropdown.
  const listRes = await sheets.spreadsheets.values.get({ spreadsheetId: id, range: `Settings!A${STATUS_LIST_FIRST}:A60` });
  const list = (listRes.data.values || []).map((r) => String(r?.[0] || '').trim());
  let end = list.findIndex((v) => !v);
  if (end < 0) end = list.length;
  const have = list.slice(0, end).includes(RETURNED_STATUS);
  const lastRow = STATUS_LIST_FIRST + end - 1 + (have ? 0 : 1);
  if (!have) {
    if (list[end]) throw new Error(`Settings!A${lastRow} is not empty.`);
    out.statusAdded = `Settings!A${lastRow}`;
    data.push({ range: out.statusAdded, values: [[RETURNED_STATUS]] });
  }

  // 2. Total Cost on Main.
  let lastUnit = headerIdx;
  for (let i = headerIdx + 1; i < f.rows.length; i++) {
    const r = f.rows[i] || [];
    if (!String(r[idx.sku] ?? '').trim()) continue;
    lastUnit = i;
    const n = i + 1;
    const next = excludeReturnedFromTotal(r[idx.totalCost], { costCell: `${colA1(idx.cost)}${n}`, statusCell: `${colA1(idx.status)}${n}` });
    if (next) { out.totalCost++; data.push({ range: `${tab}!${colA1(idx.totalCost)}${n}`, values: [[next]] }); }
  }

  // 3. Lots Overview sums.
  const lots = await sheets.spreadsheets.values.get({ spreadsheetId: id, range: "'Lots Overview'!A1:J1000", valueRenderOption: 'FORMULA' });
  (lots.data.values || []).forEach((row, i) => (row || []).forEach((cell, c) => {
    const next = excludeReturnedFromLotSum(cell, { cost: colA1(idx.cost), price: colA1(idx.price), status: colA1(idx.status) });
    if (next) { out.lotSums++; data.push({ range: `'Lots Overview'!${colA1(c)}${i + 1}`, values: [[next]] }); }
  }));

  out.dropdownRows = lastUnit - headerIdx;
  if (dryRun) return out;
  if (data.length > 4000) throw new Error(`Refusing to rewrite ${data.length} cells in one go.`);
  for (let k = 0; k < data.length; k += 200) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: id, requestBody: { valueInputOption: 'USER_ENTERED', data: data.slice(k, k + 200) }
    });
  }
  out.written = data.length;

  // 4. Point every Status dropdown at the longer list, down to the sheet's last row.
  const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: 'sheets.properties(sheetId,title,gridProperties.rowCount)' });
  const main = (meta.data.sheets || []).find((s) => s.properties?.title === tab);
  if (!main) throw new Error(`Tracker tab "${tab}" not found.`);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: { requests: [{ setDataValidation: {
      range: { sheetId: main.properties.sheetId, startRowIndex: headerIdx + 1, endRowIndex: main.properties.gridProperties.rowCount, startColumnIndex: idx.status, endColumnIndex: idx.status + 1 },
      rule: { condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: `=Settings!$A$${STATUS_LIST_FIRST}:$A$${lastRow}` }] }, showCustomUi: true, strict: false }
    } }] }
  });
  return out;
}
