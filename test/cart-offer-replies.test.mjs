// Replying "opt out" to the cart offer unsubscribes; our own quoted footer must not.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { consentStatus } from '../lib/consent.js';
import { asksToOptOut, processOptOutReplies } from '../lib/cart-offer-replies.js';

suite('Cart offer replies');

test('reads what was typed, not the quoted email', () => {
  for (const b of ['Please opt out', 'opt-out', 'Unsubscribe me', 'STOP', 'remove me from your list', 'stop emailing me']) assert(asksToOptOut('Re: cart', b), b);
  const quoted = 'Is delivery available?\n\nOn Mon, Dec 28, 2026 Bargain Bay wrote:\n> Unsubscribe';
  assert(!asksToOptOut('Re: Extra 5% off your cart', quoted));
  assert(!asksToOptOut('Re: cart', 'Can you stop by Saturday?'));
  assert(asksToOptOut('unsubscribe', ''));
});

test('only addresses we emailed are unsubscribed, once', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO cart_offers (email, skus, pct, claim_by, sent_at) VALUES ('a@x.ca','{A1}',5, now(), now())`);
    const list = async () => ({ emails: [{ id: 'm1', from: 'A <A@x.ca>' }, { id: 'm2', from: 'z@x.ca' }] });
    const read = async () => ({ subject: 'Re: your cart', body: 'opt out please' });
    equal((await processOptOutReplies({ list, read })).optedOut, ['a@x.ca']);
    equal((await consentStatus(['a@x.ca'], 'email')).get('a@x.ca').basis, 'withdrawn');
    equal((await processOptOutReplies({ list, read })).optedOut, []);
  } finally { done(); }
});
