// "How many stops are on today?" — the in-app assistant has to be able to say.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { createJob } from '../lib/jobs.js';
import { toolsForPerson } from '../lib/assistant/tools.js';
import { torontoToday } from '../lib/constants.js';

suite('assistant — the day\'s delivery stops');

const tool = (teams) => toolsForPerson({ teams }).mine.find((t) => t.name === 'delivery_stops');

test('staff have it; drivers and RS Ops crew do not', () => {
  assert(tool(['sales']), 'sales');
  assert(!tool(['driver']), 'a driver only ever sees their own stops');
  assert(!tool(['warehouse']), 'RS Ops crew get no customer list');
});

test('it counts the day and never carries money', async () => {
  const { done } = await withTestDb();
  try {
    await createJob({ type: 'delivery', customerName: 'Pat', address: '1 Main St', city: 'Ajax', jobDate: torontoToday(), chargeAmount: 95 }, { name: 'Test' });
    await query(`UPDATE jobs SET pay_amount = 40`);
    const r = await tool(['sales']).run({}, {});
    equal(r.total, 1);
    equal(r.noDriver, 1);
    equal(r.stops[0].customer, 'Pat');
    equal(r.stops[0].driver, 'nobody');
    const text = JSON.stringify(r);
    assert(!/charge|payAmount|"pay"/i.test(text) && !text.includes('95'), text);
    const next = await tool(['sales']).run({ day: 'tomorrow' }, {});
    equal(next.total, 0);
  } finally {
    done();
  }
});
