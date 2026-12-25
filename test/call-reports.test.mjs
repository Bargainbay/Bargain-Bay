import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { reportCalls, reportOf } from '../lib/call-reports.js';

const detail = { status: 'done', metadata: { call_duration_secs: 75, phone_call: { external_number: '+14165550123' } },
  transcript: [{ role: 'user', message: 'Do you have a fridge?' }], analysis: { transcript_summary: 'Asked about a fridge.' } };
const list = async (path) => path.startsWith('?')
  ? { conversations: [{ conversation_id: 'c1', status: 'done' }, { conversation_id: 'c2', status: 'in-progress' }] }
  : detail;

suite('receptionist — a report after every call');

test('the report names the caller, the length and what was said', () => {
  const r = reportOf(detail);
  assert(r.caller.includes('555'), r.caller);
  equal(r.length, '1m 15s');
  equal(r.summary, 'Asked about a fridge.');
});

test('each finished call is reported once; a call still going waits', async () => {
  const db = await withTestDb();
  try {
    const mails = [];
    const io = { list, sms: async () => ({ ok: true }), email: async (m) => { mails.push(m); return { ok: true }; }, recording: async () => ({ filename: 'call-c1.mp3', content: 'aGk=' }) };
    equal((await reportCalls(io)).sent, 1);
    equal((await reportCalls(io)).sent, 0);
    equal(mails.length, 1);
    equal(mails[0].attachments[0].filename, 'call-c1.mp3');
  } finally { db.done(); }
});

test('a failed call raises one plain line-down alert, not one per call', async () => {
  const db = await withTestDb();
  try {
    const mails = [];
    const failed = { status: 'failed', metadata: { phone_call: { external_number: '+14165550123' }, error: { reason: 'quota exceeded' } } };
    const io = { list: async (p) => p.startsWith('?') ? { conversations: [{ conversation_id: 'f1', status: 'failed' }, { conversation_id: 'f2', status: 'failed' }] } : failed,
      sms: async () => ({ ok: true }), email: async (m) => { mails.push(m); return { ok: true }; }, recording: async () => null };
    equal((await reportCalls(io)).sent, 2);
    const alerts = mails.filter((m) => m.subject.startsWith('ACTION NEEDED'));
    equal(alerts.length, 1);
    assert(alerts[0].html.includes('quota exceeded'), alerts[0].html);
  } finally { db.done(); }
});
