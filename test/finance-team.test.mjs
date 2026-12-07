// The finance team reports to the owner, through the Manager, and changes nothing.
import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { financePack, saveFinanceBrief, financeBrief, financeBriefHtml } from '../lib/finance-team.js';
import { runToolC, TOOLS_C } from '../lib/manager-tools-c.js';
import { DEPTS, toolsFor, isGated } from '../lib/manager-policy.js';

suite('finance team');

test('the figures come back whole on an empty database, with nothing left unread', async () => {
  const db = await withTestDb();
  try {
    const p = await financePack();
    equal(p.notRead, []);
    equal(p.open.suppliers.total, 0);
    equal(p.books.openingBalancesSet, false);
    assert(!JSON.stringify(p).includes('topCustomers'));
  } finally { db.done(); }
});

test('a report is filed, read back, and only the owner hears it', async () => {
  const db = await withTestDb();
  try {
    equal((await saveFinanceBrief({ headline: 'x', text: 'short' })).error !== undefined, true);
    await saveFinanceBrief({ headline: 'Cash is tight <this week>', text: 'a'.repeat(200), actions: ['Mark paid bills', '', 'Sort the bank'] });
    const b = await financeBrief();
    equal(b.actions, ['Mark paid bills', 'Sort the bank']);
    assert(financeBriefHtml(b).includes('&lt;this week&gt;'));
    equal((await runToolC('finance_team_report', {}, { caller: 'Owner' })).headline, b.headline);
    const other = await runToolC('finance_team_report', {}, { caller: 'Ravi' });
    assert(other.error && !other.headline);
  } finally { db.done(); }
});

test('only the General Manager holds it, and it is a read', () => {
  assert(!isGated('finance_team_report'));
  for (const d of ['delivery', 'sales', 'tech']) equal(toolsFor(d, TOOLS_C).some((t) => t.name === 'finance_team_report'), false);
  equal(DEPTS.gm.tools, '*');
});
