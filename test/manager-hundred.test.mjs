// The 100 ideas are all accounted for and wired into the Manager.
import { suite, test, assert, equal } from './_harness.mjs';
import { PARTS, TOOLS_C100, GATED_C100, JOBS_C100, PLANS_C100, IDEAS_C100 } from '../lib/manager-hundred.js';
import { TOOLS } from '../lib/manager-tools.js';
import { JOBS } from '../lib/manager-auto-rules.js';
import { PLANS } from '../lib/manager-auto-plans.js';
import { TOOL_TIER, GM_ONLY } from '../lib/manager-policy.js';
import { NEVER_QUIET } from '../lib/manager-perms.js';

suite('manager — the 100 ideas');

test('every idea from 1 to 100 is accounted for, once', () => {
  const numbers = PARTS.flatMap((p) => Object.keys(p.IDEAS).map(Number)).sort((a, b) => a - b);
  equal(numbers, Array.from({ length: 100 }, (_, i) => i + 1));
  assert(Object.values(IDEAS_C100).every((i) => ['report', 'action', 'job', 'existing', 'cannot'].includes(i.how) && i.note));
});

test('the tools are registered once, gated, owner-line only and never quiet', () => {
  for (const t of TOOLS_C100) {
    equal(TOOLS.filter((x) => x.name === t.name).length, 1, t.name);
    assert(GM_ONLY.includes(t.name), `${t.name} is not GM only`);
  }
  for (const name of GATED_C100) { equal(TOOL_TIER[name], 'owner'); assert(NEVER_QUIET.has(name)); }
});

test('every new job starts off, has a plan, and clashes with no older job', () => {
  for (const [id, job] of Object.entries(JOBS_C100)) {
    equal(job.defaultOn, false, id);
    equal(typeof PLANS_C100[id], 'function', id);
    equal(JOBS[id], job, id);
    equal(PLANS[id], PLANS_C100[id], id);
  }
  equal(Object.keys(JOBS_C100).length, PARTS.reduce((a, p) => a + Object.keys(p.JOBS).length, 0));
});
