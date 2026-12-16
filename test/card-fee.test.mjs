// The 2.4% credit card fee is a service line, and is never delivery income.
import { suite, test, equal } from './_harness.mjs';
import { isCardFeeLine, CARD_FEE_LINE, isHaulAwayLine, isInstallLine } from '../lib/constants.js';
import { serviceBilling } from '../lib/jobs.js';

suite('card fee');
test('it is recognised, and is not billed as delivery or service work', () => {
  equal(isCardFeeLine('service', CARD_FEE_LINE), true);
  equal(isHaulAwayLine('service', CARD_FEE_LINE), false);
  equal(isInstallLine('service', CARD_FEE_LINE), false);
  equal(serviceBilling([
    { kind: 'service', title: 'Delivery', price: 80 },
    { kind: 'service', title: CARD_FEE_LINE, price: 24 }
  ]), 80);
});
