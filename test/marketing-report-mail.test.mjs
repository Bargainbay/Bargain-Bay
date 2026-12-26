import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { doTheseFirst, snapshotFromEmail } from '../lib/manager-marketing.js';

test('the meeting gets the top actions, not the tables', () => {
  const t = 'Marketing Report\nRead only.\n1. Do these first\nClose the quote.\nCall the applicants.\n2. Bargain Bay numbers\nspend 1';
  const out = doTheseFirst(t);
  assert.match(out, /Call the applicants/);
  assert.doesNotMatch(out, /spend 1/);
});

test('only a report subject newer than the copy we hold is read', async () => {
  let read = 0;
  const mail = {
    listSubjects: async () => ({ emails: [
      { id: 'a', subject: 'Re: something Marketing Report', internalDate: 5000 },
      { id: 'b', subject: 'Marketing Report 2026-12-19: call', internalDate: 4000 }
    ] }),
    readEmail: async () => { read += 1; return { body: '' }; }
  };
  assert.equal(await snapshotFromEmail({ at: new Date(4000).toISOString() }, { mail, now: new Date(9000) }), null);
  assert.equal(read, 0);
});
