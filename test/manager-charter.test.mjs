// The Manager's charter and the rules it learns by being corrected.
//
// Two things must hold: a correction is still there on the next call, and a rule
// the owner gave on his own line (money, people) never reaches the crew's
// assistant unless he said it was for the team.
import { suite, test, assert } from './_harness.mjs';
import { withTestDb } from './db.mjs';
import { ownerRulebook, teamRulebook, rememberRule } from '../lib/manager-charter.js';
import { setPlaybook } from '../lib/playbook.js';
import { CHARTER_DEPT, RULES_DEPT, TEAM_RULES_DEPT } from '../lib/manager-charter-text.js';

suite('manager — charter and learned rules');

// The playbook keeps a one-minute cache, so each test writes what it relies on.
async function fresh(fn) {
  const { done } = await withTestDb();
  try {
    for (const dept of ['global', CHARTER_DEPT, RULES_DEPT, TEAM_RULES_DEPT]) await setPlaybook('', { dept });
    await fn();
  } finally { done(); }
}

test('with nothing saved, the Manager still has a charter with routines', async () => {
  await fresh(async () => {
    const book = await ownerRulebook();
    assert(book.includes('ONE named owner'), 'definition of good');
    assert(book.includes('## Routines') && book.includes('Hand back:'), 'routines');
  });
});

test('what the owner writes replaces the default, and the company playbook comes too', async () => {
  await fresh(async () => {
    await setPlaybook('# My charter\nCash first.', { dept: CHARTER_DEPT });
    await setPlaybook('We close at 8.', { dept: 'global' });
    const book = await ownerRulebook();
    assert(book.includes('My charter') && !book.includes('## Routines'));
    assert(book.includes('We close at 8.'));
  });
});

test('A CORRECTION IS STILL THERE NEXT TIME', async () => {
  await fresh(async () => {
    await rememberRule('Never read SKUs to me', { day: '2026-12-07' });
    await rememberRule('Round money to the nearest hundred', { day: '2026-12-07' });
    const book = await ownerRulebook();
    assert(book.includes('Never read SKUs to me') && book.includes('Round money to the nearest hundred'));
  });
});

test('AN OWNER-ONLY RULE NEVER REACHES THE CREW', async () => {
  await fresh(async () => {
    await rememberRule('Driver pay questions come to me only');
    await rememberRule('Always call before arriving', { everyone: true });
    const crew = await teamRulebook();
    assert(!crew.includes('Driver pay'), 'owner rule leaked to the crew');
    assert(crew.includes('Always call before arriving'), 'team rule reaches the crew');
    assert((await teamRulebook({ admin: true })).includes('Driver pay'), 'the owner sees both');
  });
});

test('an empty correction saves nothing', async () => {
  await fresh(async () => {
    assert((await rememberRule('   ')) === null);
    assert(!(await ownerRulebook()).includes('RULES HE HAS GIVEN YOU'));
  });
});
