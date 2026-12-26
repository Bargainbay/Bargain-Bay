import { test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { sendErrand, listErrands } from '../lib/manager-errands.js';
import { isOwnerOnly } from '../lib/manager-policy.js';
import { quietCheck } from '../lib/manager-perms.js';

test('an errand is mailed to the office mailbox itself and reads as waiting until answered', async () => {
  const sent = [];
  const mail = {
    sendEmail: async (inbox, m) => { sent.push({ inbox, ...m }); return { ok: true }; },
    listSubjects: async (inbox, { query }) => { assert.match(query, /^in:sent /); return { emails: [
      { id: 'r', subject: 'Errand result #abc: done' },
      { id: 'b', subject: 'Manager errand #abc pause the ad' },
      { id: 'c', subject: 'Manager errand #def raise the budget' }
    ] }; },
    readEmail: async () => ({ body: 'paused' })
  };
  const r = await sendErrand('Pause the giveaway ad', { mail });
  assert.equal(sent[0].to, sent[0].inbox);
  assert.match(sent[0].subject, new RegExp(`^Manager errand #${r.id} `));
  const list = await listErrands({ mail });
  assert.deepEqual(list.map((e) => e.status), ['done', 'waiting for the computer']);
});

test('the computer is only ever sent after a yes', async () => {
  assert.ok(isOwnerOnly('computer_task'));
  assert.equal((await quietCheck('computer_task')).quiet, false);
});
