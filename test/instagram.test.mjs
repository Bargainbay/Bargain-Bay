import { suite, test, assert, equal } from './_harness.mjs';
import crypto from 'node:crypto';
import { withTestDb } from './db.mjs';
import { handoffReason, replyProblem, DISCLOSURE } from '../lib/instagram-rules.js';
import { ingest, respond, parseEvents, signatureValid, setMode, sendByPerson, inbox } from '../lib/instagram.js';

const cust = (body) => ({ source: 'customer', body, at: new Date() });

suite('instagram replies');

test('the winner who answered the skill question is never auto answered', () => {
  const body = 'Amazing!!! Answer is 57 Yes I’m an Ontario resident over 18. Yes I’m okay with you naming me as the winner.';
  equal(handoffReason({ history: [cust(body)] }), 'Giveaway winner or prize');
  equal(handoffReason({ history: [cust('ok thanks')], draw: 'selected' }), 'Giveaway winner');
  assert(handoffReason({ history: [{ source: 'person', body: 'hi', at: new Date() }, cust('ok')] }));
  equal(handoffReason({ history: [cust('do you have any fridges?')] }), null);
});

test('an invented price or a foreign link is refused', () => {
  const facts = 'Fridge | $499.99 | https://bargainbay.ca/product/A';
  equal(replyProblem('It is $499.99: https://bargainbay.ca/product/A', facts), null);
  assert(replyProblem('It is $450', facts));
  assert(replyProblem('See https://bargainbay.ca.evil.com/x', facts));
});

test('signature and payload parsing', () => {
  const raw = '{"a":1}';
  const good = `sha256=${crypto.createHmac('sha256', 's').update(raw).digest('hex')}`;
  assert(signatureValid(raw, good, 's'));
  assert(!signatureValid(raw, good, 'other'));
  const ev = parseEvents({ object: 'instagram', entry: [{ messaging: [
    { sender: { id: 'me' }, recipient: { id: 'c1' }, message: { mid: 'm', text: 'x', is_echo: true } }] }] });
  equal(ev[0].igsid, 'c1');
});

test('draft by default, auto sends once with disclosure, sensitive waits', async () => {
  const { done } = await withTestDb();
  try {
    const who = { getProfile: async () => ({ username: 'buyer' }) };
    const msg = (mid, body, igsid = 'c1') => ({ mid, igsid, echo: false, body, at: new Date() });
    const sent = [];
    const deps = {
      facts: async () => 'IN STOCK: Fridge $499', ask: async () => ({ handoff: false, reply: 'Yes, $499' }),
      send: async (_to, text) => { sent.push(text); return `out${sent.length}`; }
    };
    await ingest([msg('1', 'any fridges?')], who);
    equal((await respond('c1', deps)).did, 'drafted');
    equal(sent.length, 0);
    equal((await ingest([msg('1', 'any fridges?')], who)).length, 0);   // Meta retry

    const [t] = await inbox();
    await sendByPerson({ igsid: 'c1', draftId: t.draft_id, text: t.draft, by: 'a@b.c' }, deps);
    assert(await sendByPerson({ igsid: 'c1', draftId: t.draft_id, text: 'again', by: 'a@b.c' }, deps).then(() => false, () => true));
    equal(sent.length, 1);

    await setMode('auto');
    await ingest([msg('2', 'do you deliver?', 'c2')], who);
    equal((await respond('c2', deps)).did, 'sent');
    assert(sent[1].endsWith(DISCLOSURE));

    await ingest([msg('3', 'I want a refund', 'c3')], who);
    equal((await respond('c3', deps)).did, 'handoff');
    equal(sent.length, 2);
  } finally { done(); }
});
