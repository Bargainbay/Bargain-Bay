import { suite, test, assert, equal } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { query } from '../lib/db.js';
import { handOffOverdue } from '../lib/overdue-handoff.js';
import { findStaff } from '../lib/staff-texts.js';
import { openTasks } from '../lib/manager-chase.js';

suite('overdue invoices go to sales by themselves');

const NOON = new Date('2026-12-11T17:00:00Z');

test('each overdue invoice becomes one task for sales at work, and closes once paid', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO employees (email, name, role_label) VALUES ('a@x.ca','Asha','Sales'), ('c@x.ca','Cal','Cleaner')`);
    await query(`INSERT INTO staff_shifts (employee_id, started_at) SELECT id, $1 FROM employees`, [new Date('2026-12-11T14:00:00Z').toISOString()]);
    await query(`INSERT INTO invoices (number, email, name, status, subtotal, hst, total, due_date)
      VALUES ('INV-1','p@x.ca','Pat','open',100,13,113,'2026-12-01'), ('INV-2','m@x.ca','Multani Homes','open',100,13,113,'2026-12-01'),
             ('INV-3','n@x.ca','Not Due','open',100,13,113,'2026-12-30')`);
    const first = await handOffOverdue({ now: NOON, production: false });
    equal(first.created, 1);
    await query(`INSERT INTO invoices (number, email, name, status, subtotal, hst, total, due_date) VALUES ('INV-13','q@x.ca','Quinn','open',100,13,113,'2026-11-01')`);
    await query(`INSERT INTO manager_tasks (title, owner_name, due_on, created_by) VALUES ('Call Quinn about overdue INV-13','Asha','2026-12-11','Manager (AI)')`);
    equal((await handOffOverdue({ now: NOON, production: false })).created, 0);
    const [t] = await openTasks({ today: '2026-12-11' });
    equal(t.owner_name, 'Asha');
    assert(t.title.startsWith('Chase INV-1: Pat owes'));
    equal((await handOffOverdue({ now: NOON, production: false })).created, 0);
    await query(`UPDATE invoices SET status = 'paid' WHERE number = 'INV-1'`);
    equal((await handOffOverdue({ now: NOON, production: false })).closed, 1);
    equal((await openTasks({ today: '2026-12-11' })).length, 1); // only the one made by hand is left
  } finally { done(); }
});

test('one person with a staff login and a driver login is one person', async () => {
  const { done } = await withTestDb();
  try {
    await query(`INSERT INTO employees (email, name) VALUES ('r@x.ca','Roushi')`);
    await query(`INSERT INTO users (email, name, password_hash, is_driver, phone) VALUES ('driver-1@drivers.bargainbay.ca','Roushi','x',true,'4165550100')`);
    const { matches } = await findStaff('Roushi');
    equal(matches.length, 1);
    equal(matches[0].email, 'r@x.ca');
    assert(matches[0].phoneKey);
  } finally { done(); }
});
