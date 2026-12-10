// The next forty are only abilities once the call can reach them.
import { suite, test, assert, equal } from './_harness.mjs';
import { TOOLS } from '../lib/manager-tools.js';
import { toolsFor, tierOf } from '../lib/manager-policy.js';
import { REHEARSAL_READS } from '../lib/manager-rehearsal-rules.js';
import { JOBS } from '../lib/manager-auto-rules.js';
import { PLANS } from '../lib/manager-auto-plans.js';
import { classifyDropPH } from '../lib/manager-next-phone.js';

const READS = ['close_loop', 'forty_look', 'fill_look', 'perms_look', 'workshop', 'partner_desk', 'selling_desk', 'records', 'my_time', 'grow_look', 'grow_sales', 'client_growth', 'shop_check', 'self_check', 'money_work', 'call_history', 'customer_care', 'team_insight', 'stock_insight', 'trust_check', 'ahead_insight', 'sales_help', 'floor_help', 'owner_desk', 'client_insight', 'web_insight', 'aftersale_insight', 'risk_check', 'crew_help', 'vacation', 'stand_in', 'cover_money', 'cover_customers', 'people_cover', 'standin_day'];
const GATED = ['close_loop_do', 'forty_do', 'fill_do', 'perms_do', 'workshop_do', 'partner_desk_do', 'selling_desk_do', 'records_do', 'my_time_do', 'grow_do', 'grow_sales_do', 'client_growth_do', 'shop_record', 'self_set', 'money_act', 'customer_message', 'team_record', 'stock_record', 'trust_act', 'ahead_record', 'sales_help_act', 'floor_record', 'owner_record', 'client_action', 'web_record', 'aftersale_action', 'risk_record', 'crew_action', 'vacation_set', 'stand_in_decide', 'standin_do', 'cover_money_act', 'cover_customers_do', 'people_cover_act'];

suite('manager — the next forty are wired in');

test('every new tool is offered, once, and the ones that change things wait for a yes', () => {
  const names = TOOLS.map((t) => t.name);
  for (const n of [...READS, ...GATED, 'phone_option']) equal(names.filter((x) => x === n).length, 1, n);
  for (const n of GATED) assert(['gated', 'owner'].includes(tierOf(n)), n);
  for (const n of READS) assert(REHEARSAL_READS.has(n), n);
  for (const n of GATED) assert(!REHEARSAL_READS.has(n), n);
  equal(toolsFor('tech', TOOLS).some((t) => t.name === 'money_work'), false);
});

test('every automatic job has a plan, and none that reaches a customer is on', () => {
  for (const [k, j] of Object.entries(JOBS)) {
    assert(PLANS[k], k);
    if (j.audience === 'customer') assert(!j.defaultOn, k);
  }
});

test('the failure that hung up on him counts as a drop', () => {
  const call = { trigger: 'cron', answered_at: new Date(), status: 'answered', ended_at: null };
  const conversation = { status: 'failed', metadata: { termination_reason: 'Generating the LLM response took too long.', error: { code: 1002, reason: 'llm_error' } } };
  equal(classifyDropPH({ call, params: { CallStatus: 'completed' }, conversation }).dropped, true);
  equal(classifyDropPH({ call, params: { CallStatus: 'completed' }, conversation: { status: 'done', metadata: { termination_reason: 'Call ended by remote party' } } }).dropped, false);
});
