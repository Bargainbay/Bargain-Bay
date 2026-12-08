import { suite, test, equal, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { __useTestDatabase } from '../lib/db.js';
import { runToolN } from '../lib/manager-tools-n.js';
import { zipStore } from '../lib/zip-lite.js';
import { readXlsx } from '../lib/xlsx-lite.js';
import { cleanSerial, parseBlocks, matchSheet, fillSheet } from '../lib/serial-sheet.js';

suite('supplier serial sheet');

const cell = (ref, v) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
const sheet = (rows) => zipStore([
  { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="S" sheetId="1"/></sheets></workbook>' },
  { name: 'xl/worksheets/sheet1.xml', data: `<worksheet><cols><col min="4" max="9" width="8"/></cols><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => (v ? cell(`${'ABC'[j]}${i + 1}`, v) : '')).join('')}</row>`).join('')}</sheetData></worksheet>` }
]);
const good = '541711001CCB5205100875';
const unit = (id, invoice, model, serial, extra = {}) => ({ id, lot: invoice, invoice, lotAt: '2026-11-04T00:00:00Z', brand: 'Midea', model, serial, arrived: true, workStatus: 'Working', issues: [], damage: 'No damage', ...extra });

test('serials are tidied, and incomplete or placeholder ones are refused', () => {
  equal(cleanSerial('S/N:541-310A0816-B731-0410738', 'Midea'), '541310A0816B7310410738');
  equal(cleanSerial('541381 541381AZB9GB1305K00047', 'Midea'), '541381AZB9GB1305K00047');
  equal(cleanSerial('54171100CCB52D510', 'Midea'), '');
  equal(cleanSerial('80027045', 'Midea'), '');
});

test('their sheet is matched load by load and handed back in their layout', () => {
  const file = sheet([['BOLS', 'MODEL', 'SERIAL'], [], ['BL-CAS-03NOV2026-ON', 'MER30B14ASTC'], [null, 'MLTW52M2BGG'], [], ['SERE1', 'MRF18B4AST'], [], ['SERE1', 'MRF18B4AST']]);
  const parsed = parseBlocks(file);
  equal(parsed.blocks.map((b) => b.rows.map((r) => r.row)), [[3, 4], [6], [8]]);
  const result = matchSheet(parsed.blocks, [
    unit('A-001', 'PS-INV100', 'MER30B14ASTC', good),
    unit('A-002', 'PS-INV100', 'MLTW52M2BWW', 'oops', { workStatus: 'Partially working', issues: ['Leaking'] }),
    unit('B-001', 'PS-INV101', 'MRF18B4AST', '80027045', { arrived: false })
  ], { now: Date.parse('2026-12-08') });
  equal(result.filled, 1);
  equal(result.rows[3].note, '');
  equal(result.rows.map((r) => r.serial), [good, '', '', '']);
  assert(/NOT WORKING PROPERLY - leaking/.test(result.rows[1].note));
  assert(result.problems.join('\n').includes('on their sheet twice'));
  assert(result.problems.join('\n').includes('Came in as MLTW52M2BWW'));
  const out = readXlsx(fillSheet(file, parsed, result.rows)).rows;
  equal(out[0][3], 'NOTES');
  equal(out[1][2], good);
});

test('some other spreadsheet is not mistaken for a serial sheet', () => {
  equal(parseBlocks(sheet([['RMA', 'Customer']])), null);
});

test('the supplier gets only the file he checked, once, after he asks', async () => {
  await withTestDb();
  try {
    const sent = [];
    const file = sheet([['BOLS', 'MODEL', 'SERIAL'], ['SERE1', 'MER30B14ASTC']]);
    const mail = {
      inboxes: () => ['service@example.test'],
      listAttachmentEmails: async () => ({ emails: [{ id: 'm1', date: '2026-12-08', attachments: [{ attachmentId: 'a', filename: 'Loads.xlsx' }] }] }),
      getAttachment: async () => ({ base64: file.toString('base64') }),
      readEmail: async () => ({ from: 'Me <me@example.test>', body: 'From: Barb <barb@secondshop.ca>', subject: 'Fwd: MIDEA LOADS', threadId: 't', messageId: '<1>' }),
      sendEmail: async (inbox, m) => { sent.push(m); }
    };
    const units = async () => [unit('A-001', 'PS-INV100', 'MER30B14ASTC', good, { lotAt: new Date().toISOString() })];
    assert((await runToolN('send_supplier_serials', {}, {}, null, { mail })).error);
    assert((await runToolN('fill_supplier_serials', {}, {}, null, { mail, units })).ok);
    equal(sent.length, 1);
    equal(sent[0].to, 'service@example.test');
    assert((await runToolN('send_supplier_serials', {}, {}, null, { mail })).ok);
    equal(sent[1].to, 'barb@secondshop.ca');
    assert((await runToolN('send_supplier_serials', {}, {}, null, { mail })).error);
    equal(sent.length, 2);
  } finally { __useTestDatabase(null); }
});

test('a blank cell does not shift the next value into its column', () => {
  const file = zipStore([
    { name: 'xl/workbook.xml', data: '<workbook/>' },
    { name: 'xl/worksheets/sheet1.xml', data: `<worksheet><sheetData><row r="1"/><row r="2"><c r="A2" s="1"/>${cell('B2', 'x')}</row></sheetData></worksheet>` }
  ]);
  equal(readXlsx(file).rows, [['', 'x']]);
});

test('a unit that arrived as something else is still matched and said so', () => {
  const file = sheet([['BOLS', 'MODEL', 'SERIAL'], ['SERE9', 'MER30B14ASTC'], [null, 'MER30B14ASTC'], [null, 'MRF18B4AST']]);
  const result = matchSheet(parseBlocks(file).blocks, [
    unit('C-001', 'PS-INV200', 'MER30B14ASTC', good),
    unit('C-002', 'PS-INV200', 'MER30B14ASTC', '541711001CCB5205100780'),
    unit('C-003', 'PS-INV200', 'MDF24P2BST', '541760001T7B3021300011')
  ], { now: Date.parse('2026-12-08') });
  equal(result.filled, 3);
  assert(result.rows[2].note.startsWith('Came in as MDF24P2BST, not MRF18B4AST.'));
});
