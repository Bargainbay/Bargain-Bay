// The rules the Manager runs by, as data and pure functions. NO imports: the tests,
// the call route and the tools all read it, and so can a screen.
//
// THE MODEL (owner, 2026-11-17): the Manager acts like a general manager reporting
// to the CEO. It can do what an admin can do, EXCEPT where money is concerned:
//   · anything to do with PRICING or FINANCIALS is run past the owner first, on the
//     call, with a read-back and a "yes" on a LATER turn (lib/manager-call.js
//     enforces that in code, not in the prompt);
//   · refunds, discounts and voids happen ONLY on the owner's own instruction —
//     the Manager may suggest one, never start one;
//   · anything over OWNER_APPROVAL_OVER dollars is read back as a big one;
//   · a payment it can verify from the bank's own e-transfer email IS marked paid
//     by itself (amount exact, date sane, name matching); a name that differs is
//     reported, never silently accepted;
//   · it never moves money out of the bank or deletes, and it only takes access away
//     (giving a login by phone is off unless MANAGER_VOICE_GRANTS=on).
// Everything is logged and emailed; the day ends with a report.

export const OWNER_APPROVAL_OVER = 50;

// Who may ring in. A call from any other number is refused before the Manager says
// a word — an inbound line that answers anybody is a back door into the business.
//
// THE NUMBERS ARE NOT IN THE SOURCE (2026-11-20). This repository is public, and an allow-list of
// phone numbers published in it is exactly what somebody needs to spoof caller ID and talk to the
// Manager. They live in the environment: MANAGER_CALLERS="Owner:4165550100,Ravi:4165550101"
// (name:number, comma-separated, any number formatting). UNSET MEANS NOBODY: the line refuses every
// caller, which fails closed. In production the scan raises a high issue until it is set.
export function callers(env = process.env) {
  return String(env.MANAGER_CALLERS || '').split(',').map((part) => {
    const i = part.indexOf(':');
    if (i < 1) return null;
    const name = part.slice(0, i).trim();
    const number = String(part.slice(i + 1)).replace(/\D/g, '').slice(-10);
    return name && number.length === 10 ? { name, number } : null;
  }).filter(Boolean);
}

export const digitsOf = (s) => String(s || '').replace(/\D/g, '');
const tail10 = (s) => digitsOf(s).slice(-10);
export function callerFor(from) {
  const t = tail10(from);
  if (t.length < 10) return null;
  return callers().find((c) => c.number === t) || null;
}

// ── Departments ─────────────────────────────────────────────────────────────
// One Manager (gm) and two department managers who report to it. A department is
// a hat: its own opening, its own focus, and a SUBSET of the tools. The GM has all.
export const DEPTS = {
  gm: {
    label: 'General Manager', says: 'Bargain Bay and RS Solutions general manager',
    focus: 'the whole company: sales, deliveries, stock, money, the team. The Delivery and Sales managers report to you and you report to the owner.',
    tools: '*'
  },
  delivery: {
    label: 'Delivery Manager', says: 'RS Solutions delivery manager',
    focus: 'deliveries and service calls: who is on which stop, windows, run order, route and price from the rate sheet, failed or late stops, the vans, proof of delivery and client billing for runs.',
    tools: ['rsops_look', 'floor_help', 'floor_record', 'call_history', 'phone_option', 'customer_care', 'customer_message', 'ops_insight', 'ops_record', 'customer_history', 'add_meeting', 'call_customer', 'warranty_to_maker', 'change_customer_contact', 'book_pickup_time', 'add_client_stop', 'send_proof_of_delivery', 'set_second_driver', 'text_run_sheet', 'text_call_list', 'staff_replies', 'book_delivery', 'open_service_call', 'finish_stop', 'record_gas', 'auto_jobs', 'preview_auto_job', 'dispatch_order', 'unexplained_failures', 'record_cause', 'customer_ratings', 'one_on_one', 'log_decision', 'assign_task', 'list_tasks', 'close_task', 'people_review', 'todays_plan', 'text_employee', 'late_stops', 'loose_ends', 'money_at_the_door', 'where_are_vans', 'move_stop_day', 'reopen_stop', 'cancel_stop', 'confirm_door_money', 'reject_door_money', 'book_revisit', 'move_unit', 'unit_location', 'post_team_message', 'morning_brief', 'follow_ups_due', 'complete_follow_up', 'business_snapshot', 'list_drivers', 'assign_stop', 'set_stop_window', 'reorder_run', 'set_stop_charge', 'set_stop_pay', 'price_stop',
      'stop_details', 'delivery_board', 'plan_run', 'pull_orders', 'stale_stops_preview', 'close_stale_stops', 'add_note', 'remember_rule', 'what_i_did', 'what_happened', 'giveaway_answers', 'email_details', 'issue_details',
      'mark_handled', 'snooze_issue', 'switch_department', 'request_code_change', 'end_call']
  },
  sales: {
    label: 'Sales Manager', says: 'Bargain Bay sales manager',
    focus: 'selling: invoices and payments, quotes, pricing on units for retail and resellers, stock that is not moving, follow-ups with customers, the reseller list.',
    tools: ['call_history', 'phone_option', 'customer_care', 'customer_message', 'cancel_order_credit', 'customer_history', 'compare_reps', 'decide_affiliate', 'send_unit_photos', 'draft_ad', 'add_meeting', 'call_customer', 'draft_email_reply', 'warranty_to_maker', 'change_invoice_price', 'add_invoice_service', 'swap_invoice_unit', 'set_payment_plan', 'change_customer_contact', 'book_pickup_time', 'send_receipt', 'unlist_unit', 'scrap_unit', 'make_package', 'create_discount_code', 'mark_lead_lost', 'block_customer', 'raise_invoice', 'send_quote', 'hold_unit', 'release_hold', 'book_delivery', 'open_service_call', 'book_dropoff', 'auto_jobs', 'preview_auto_job', 'pending_approvals', 'decide_approval', 'dispatch_order', 'close_decision', 'scorecard', 'aging_plan', 'waiting_leads', 'one_on_one', 'customer_ratings', 'unexplained_failures', 'record_cause', 'log_decision', 'decisions', 'current_test', 'start_test', 'finish_test', 'company_scoreboard', 'growth_plan', 'marketing_report', 'marketing_posts', 'decide_marketing_post', 'assign_task', 'list_tasks', 'close_task', 'people_review', 'todays_plan', 'pull_meta_leads', 'find_customer', 'find_quote', 'sales_report', 'abandoned_carts', 'reseller_applications', 'list_coupons', 'store_credit_balance', 'duplicate_customers', 'resend_invoice', 'convert_quote', 'void_quote', 'set_quote_lost_reason', 'set_coupon_active', 'decide_reseller', 'issue_store_credit', 'apply_store_credit', 'add_customer_note', 'complete_follow_up', 'follow_ups_due', 'raise_cart_follow_ups', 'unit_location', 'post_team_message', 'morning_brief', 'business_snapshot', 'find_invoice', 'find_unit', 'stale_stock', 'set_list_price', 'set_reseller_price', 'back_to_tracker_price', 'mark_invoice_paid',
      'record_payment', 'next_overdue_invoice', 'find_overdue_invoice', 'resolve_invoice', 'void_invoice', 'refund_invoice', 'apply_discount', 'payments_to_review', 'unbacked_payments', 'match_flagged_payment', 'scan_payments', 'add_followup',
      'edit_tracker_cell', 'edit_tracker_price_cell', 'set_tracker_status', 'add_note', 'remember_rule', 'what_i_did', 'what_happened', 'giveaway_answers', 'email_details', 'issue_details', 'mark_handled', 'snooze_issue', 'switch_department', 'request_code_change', 'end_call']
  },
  tech: {
    label: 'Tech Manager', says: 'RS Solutions tech manager',
    focus: 'the tech and refurb department: who is clocked in and for how long, repair units with no parts marked, techs stuck on one unit too long, what is waiting for parts, and texting the techs to get things moving. Some of the team speak Tamil.',
    tools: ['rsops_look', 'floor_help', 'floor_record', 'call_history', 'phone_option', 'ops_insight', 'ops_record', 'add_meeting', 'warranty_to_maker', 'scrap_unit', 'open_service_call', 'unit_flow', 'one_on_one', 'log_decision', 'assign_task', 'list_tasks', 'close_task', 'people_review', 'floor_flow', 'todays_plan', 'text_employee', 'tech_status', 'list_drivers', 'unit_location', 'find_unit', 'move_unit', 'post_team_message', 'morning_brief', 'follow_ups_due', 'complete_follow_up', 'business_snapshot', 'add_note', 'remember_rule', 'what_i_did', 'what_happened', 'giveaway_answers', 'email_details', 'issue_details',
      'mark_handled', 'snooze_issue', 'switch_department', 'request_code_change', 'end_call']
  },
};
// Books, buying and housekeeping: only the General Manager (and so only the owner's own
// line) holds these; the department managers do not.
export const GM_ONLY = ['flow_look', 'flow_do', 'stockroom_look', 'stockroom_do', 'road_look', 'road_do', 'people_look', 'people_do', 'boss_look', 'boss_do', 'fill_look', 'fill_do', 'forty_look', 'forty_do', 'perms_look', 'perms_do', 'computer_task', 'computer_task_results', 'close_loop', 'close_loop_do', 'workshop', 'partner_desk', 'selling_desk', 'records', 'my_time', 'workshop_do', 'partner_desk_do', 'selling_desk_do', 'records_do', 'my_time_do', 'grow_look', 'grow_sales', 'client_growth', 'shop_check', 'self_check', 'grow_do', 'grow_sales_do', 'client_growth_do', 'shop_record', 'self_set', 'vacation', 'stand_in', 'cover_money', 'cover_customers', 'people_cover', 'standin_day', 'vacation_set', 'stand_in_decide', 'standin_do', 'cover_money_act', 'cover_customers_do', 'people_cover_act', 'client_insight', 'client_action', 'web_insight', 'web_record', 'aftersale_insight', 'aftersale_action', 'risk_check', 'risk_record', 'crew_help', 'crew_action', 'trust_check', 'trust_act', 'ahead_insight', 'ahead_record', 'sales_help', 'sales_help_act', 'owner_desk', 'owner_record', 'fill_supplier_serials', 'send_supplier_serials', 'money_work', 'money_act', 'team_insight', 'team_record', 'stock_insight', 'stock_record', 'buying_insight', 'buying_record', 'money_insight', 'sales_insight', 'sales_record', 'company_insight', 'company_record', 'add_staff_access', 'remove_staff_access', 'add_driver', 'request_supplier_quote', 'list_expiries', 'record_expiry', 'bill_client', 'set_sales_target', 'add_recurring_cost', 'fix_shift', 'order_part', 'set_auto_job', 'bank_lines_to_sort', 'sort_bank_line', 'undo_bank_sort', 'record_cash_deposit', 'finance_team_report', 'set_scorecard', 'cash_forecast', 'payables', 'hst_position', 'stock_gaps', 'reorder_list', 'open_purchase_orders', 'fill_requests', 'approve_fill_requests',
  'reject_fill_requests', 'mark_supplier_bill_paid', 'record_affiliate_payout', 'affiliate_payout_run', 'set_reorder_point', 'health_check', 'system_messages', 'leads_and_visits', 'whats_new'];
export const deptKey = (d) => (DEPTS[d] ? d : 'gm');
export function toolsFor(dept, allTools = []) {
  const d = DEPTS[deptKey(dept)];
  if (d.tools === '*') return allTools;
  const keep = new Set(d.tools);
  return allTools.filter((t) => keep.has(t.name));
}

// ── Which tools need what ───────────────────────────────────────────────────
// act   : done now, reported after (internal, reversible, not money).
// gated : read back and run only on a LATER turn after his yes (money / pricing /
//         anything the owner said must be run by him).
// owner : gated, AND only ever on his instruction — the Manager may suggest it
//         but must not be the one to start it (refund, discount, void).
export const TOOL_TIER = {
  flow_do: 'owner', stockroom_do: 'owner', road_do: 'owner', people_do: 'owner', boss_do: 'owner',
  client_action: 'gated', web_record: 'gated', aftersale_action: 'gated', risk_record: 'gated', crew_action: 'gated',
  vacation_set: 'owner', stand_in_decide: 'owner', cover_money_act: 'owner', people_cover_act: 'owner', standin_do: 'gated', cover_customers_do: 'owner',
  grow_do: 'owner', grow_sales_do: 'owner', client_growth_do: 'owner', shop_record: 'owner', self_set: 'owner',
  workshop_do: 'owner', partner_desk_do: 'owner', selling_desk_do: 'owner', records_do: 'owner', my_time_do: 'owner',
  close_loop_do: 'owner', forty_do: 'owner', fill_do: 'owner', perms_do: 'owner',
  trust_act: 'gated', ahead_record: 'gated', sales_help_act: 'gated', floor_record: 'gated', owner_record: 'gated',
  money_act: 'gated', customer_message: 'gated', team_record: 'gated', stock_record: 'gated',
  buying_record: 'gated', sales_record: 'gated', ops_record: 'gated', company_record: 'gated',
  cancel_order_credit: 'owner', decide_affiliate: 'gated', send_unit_photos: 'gated',
  add_staff_access: 'owner', remove_staff_access: 'owner', add_driver: 'owner', call_customer: 'gated', request_supplier_quote: 'gated', warranty_to_maker: 'gated', record_expiry: 'gated',
  send_supplier_serials: 'gated',
  decide_marketing_post: 'gated', computer_task: 'owner',
  set_list_price: 'gated', set_reseller_price: 'gated', back_to_tracker_price: 'gated',
  set_stop_charge: 'gated', set_stop_pay: 'gated',
  mark_invoice_paid: 'gated', record_payment: 'gated', resolve_invoice: 'gated', match_flagged_payment: 'gated',
  edit_tracker_price_cell: 'gated', set_tracker_status: 'gated',
  void_invoice: 'owner', refund_invoice: 'owner', apply_discount: 'owner',
  issue_store_credit: 'owner', apply_store_credit: 'owner',
  resend_invoice: 'gated', convert_quote: 'gated', void_quote: 'gated', set_coupon_active: 'gated', decide_reseller: 'gated', cancel_stop: 'gated', decide_approval: 'gated',
  raise_invoice: 'gated', send_quote: 'gated', book_delivery: 'gated', finish_stop: 'gated', fix_shift: 'gated', record_gas: 'gated', book_dropoff: 'gated', order_part: 'gated', set_auto_job: 'gated',
  change_invoice_price: 'gated', add_invoice_service: 'gated', swap_invoice_unit: 'gated', set_payment_plan: 'gated', change_customer_contact: 'gated', book_pickup_time: 'gated', send_receipt: 'gated', scrap_unit: 'gated', make_package: 'gated',
  create_discount_code: 'gated', add_client_stop: 'gated', bill_client: 'gated', send_proof_of_delivery: 'gated', set_sales_target: 'gated', add_recurring_cost: 'gated', block_customer: 'gated',
  confirm_door_money: 'gated', reject_door_money: 'gated', approve_fill_requests: 'gated', reject_fill_requests: 'gated',
  mark_supplier_bill_paid: 'gated', record_affiliate_payout: 'gated',
  sort_bank_line: 'gated', record_cash_deposit: 'gated',
  set_photo_from_model: 'gated', run_inventory_sync: 'gated', close_stale_stops: 'gated', run_backup_now: 'gated'
};
export const tierOf = (name) => TOOL_TIER[name] || 'act';
export const isGated = (name) => tierOf(name) !== 'act';
export const isOwnerOnly = (name) => tierOf(name) === 'owner';

// Cells that change what something COSTS or SELLS FOR: gated. Everything else the
// Manager may fix on the tracker (notes, vendor, identity) it does at once.
export const TRACKER_PRICE_FIELDS = new Set(['retail', 'condition', 'price', 'cost', 'partsCost', 'totalCost']);
export const TRACKER_FREE_FIELDS = new Set(['notes', 'vendor', 'lot', 'category', 'description', 'make', 'model', 'serial']);

export const moneyWords = (n) => `$${Math.round(Number(n) || 0).toLocaleString('en-CA')}`;
export const overApproval = (amount) => Math.abs(Number(amount) || 0) > OWNER_APPROVAL_OVER;

// ── Stock that is not moving ────────────────────────────────────────────────
export const STALE_DAYS = 90;
const toDate = (s) => {
  const t = Date.parse(String(s || '').trim());
  return Number.isFinite(t) ? t : null;
};
export function ageDays(dateReceived, now = Date.now()) {
  const t = toDate(dateReceived);
  return t == null ? null : Math.floor((now - t) / 86400_000);
}
// A proposed drop for a unit that has sat for STALE_DAYS+. Proposes only when the
// margin is "quite high" (>= $150 and >= 20% of the price) — a thin unit has
// nowhere to go — and never below cost + 10%. Rounded to $10. The owner always
// answers with his own number; this is only the opening suggestion.
export function stalePricing({ price, cost, ageDays: age }) {
  const p = Number(price); const c = Number(cost);
  if (!(p > 0) || !(c > 0) || !(age >= STALE_DAYS)) return null;
  const margin = p - c;
  if (margin < 150 || margin < 0.2 * p) return null;
  const floor = Math.ceil((c * 1.1) / 10) * 10;
  const drop = Math.min(margin * 0.4, p * 0.25);
  const suggest = Math.max(floor, Math.round((p - drop) / 10) * 10);
  if (suggest >= p) return null;
  return { price: p, cost: c, margin: Math.round(margin), age, suggest, marginAfter: Math.round(suggest - c) };
}

// ── Matching an e-transfer to what it paid for ──────────────────────────────
const squash = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s) => squash(s).split(' ').filter((t) => t.length >= 3);
export function sameName(a, b) {
  const A = tokens(a); const B = new Set(tokens(b));
  if (!A.length || !B.size) return false;
  return A.some((t) => B.has(t));
}

// payment: { amountCents, name, at(ms) }   invoices: [{ number, balanceCents, customer, createdAt(ms) }]
// Returns { kind, invoice?, candidates? }:
//   exact         amount equals one open balance, date is after the invoice, name agrees
//   name_mismatch amount and date fit exactly one invoice but the name is different
//   date_mismatch the amount fits but the money arrived before the invoice existed
//   ambiguous     several invoices fit and the name does not pick one
//   none          nothing owes that amount
// It never picks between candidates on amount alone: many sales share a round figure.
// `recorded` is every payment a PERSON has already put on the ledger lately: [{ number, amountCents, atMs }].
// An e-transfer that was already applied by hand must never be applied again just because
// the invoice still owes the same amount (INV-1410, 2026-11-17: a $550 invoice, one $275
// deposit entered by staff, and the Manager read the same bank email and added a second
// $275, marking it paid). If a payment of this exact amount is already on the ledger within
// `recordedWindowMs` of the email, it is flagged for the owner, never applied.
export function matchPayment(payment, invoices = [], { graceMs = 36 * 3600_000, recorded = [], recordedWindowMs = 3 * 86400_000 } = {}) {
  const fits = invoices.filter((i) => i.balanceCents === payment.amountCents);
  if (!fits.length) return { kind: 'none' };
  const when = payment.at ?? Date.now();
  const already = recorded.filter((r) => r.amountCents === payment.amountCents && (r.atMs == null || Math.abs(r.atMs - when) <= recordedWindowMs));
  if (already.length) return { kind: 'already_recorded', candidates: fits, recorded: already };
  const dated = fits.filter((i) => payment.at == null || i.createdAt == null || payment.at >= i.createdAt - graceMs);
  if (!dated.length) return { kind: 'date_mismatch', candidates: fits };
  const named = dated.filter((i) => sameName(payment.name, i.customer));
  if (named.length === 1) return { kind: 'exact', invoice: named[0] };
  if (named.length > 1) return { kind: 'ambiguous', candidates: named };
  if (dated.length === 1) return { kind: 'name_mismatch', invoice: dated[0] };
  return { kind: 'ambiguous', candidates: dated };
}

// ── What a call-in is told, and the day's report ────────────────────────────
export const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
export function dayReport({ actions = [], flagged = [], calls = 0, date = '' } = {}) {
  const byDept = {};
  for (const a of actions) {
    const d = deptKey(a.detail?.dept);
    (byDept[d] = byDept[d] || []).push(a);
  }
  const lines = [];
  for (const d of ['delivery', 'sales', 'tech', 'gm']) {
    if (!byDept[d]?.length) continue;
    lines.push({ dept: DEPTS[d].label, items: byDept[d].map((a) => a.summary) });
  }
  const head = actions.length
    ? `${plural(actions.length, 'thing')} done on ${date || 'the day'}${calls ? `, ${plural(calls, 'call')} with you` : ''}.`
    : `Nothing was done on ${date || 'the day'}${calls ? `, ${plural(calls, 'call')} with you` : ''}.`;
  return { head, sections: lines, needsYou: flagged };
}
