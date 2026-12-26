// Things he does on a screen that he must be able to just SAY (owner,
// 2026-12-07): answer a rep's approval request, and send a customer's delivery
// to a driver by name. Both call the same functions the screens call.
import { query } from './db';
import { torontoToday, SERVICE_EMAIL, money } from './constants';

const S = (properties = {}, required = []) => ({ type: 'object', properties, required });
const str = (description) => ({ type: 'string', description });
const numb = (description) => ({ type: 'number', description });
const T = (name, description, input_schema = S()) => ({ name, description, input_schema });

export const TOOLS_CMD = [
  T('pending_approvals', 'Sales a rep asked him to approve (a price under the floor, or a discount) that nobody has answered: who asked, the customer, the total, why, and what is on it. Read only. Use it whenever he says approve or reject somebody\'s invoice.'),
  T('decide_approval', 'Approve or reject one of those requests. Approving RAISES the invoice and emails it to the customer, credited to the rep. Proposed first, runs after his yes.',
    S({ approval_id: numb('From pending_approvals.'), decision: { type: 'string', enum: ['approve', 'reject'] }, note: str('Anything to tell the rep.') }, ['approval_id', 'decision'])),
  T('dispatch_order', 'Send a customer\'s delivery to a driver: "dispatch Ariel\'s order to Nicholas". Give the customer name, or an order, invoice or stop number. Finds the stop (putting the order on the board first if it is not there), assigns the driver and sets the day. Done at once.',
    S({ who: str('Customer name, or BB- order, invoice or RS- stop number.'), driver_name: str(''), date: str('YYYY-MM-DD. Leave out to keep the booked day, or today if none.') }, ['who', 'driver_name']))
];

export const NAMES_CMD = new Set(TOOLS_CMD.map((t) => t.name));

// The approver on the record: the owner, through the Manager.
const APPROVER = { email: SERVICE_EMAIL, name: 'Manager (on the owner\'s instruction)' };

async function approvalRow(id) {
  const { rows } = await query('SELECT * FROM invoice_approval_requests WHERE id = $1', [Number(id) || 0]);
  return rows[0] || null;
}

// Read back from the RECORD, never from what the model typed.
export async function readBackCmd(name, input) {
  if (name !== 'decide_approval') return name;
  const r = await approvalRow(input.approval_id).catch(() => null);
  if (!r) return `answer approval request ${input.approval_id}, which I cannot find`;
  const who = `${r.requested_name || r.requested_by}'s sale to ${r.customer || 'a customer'} for ${money(Number(r.total) || 0)}`;
  if (input.decision === 'approve' && r.payload?.kind === 'invoice_edit') return `approve the change to ${r.payload.invoiceNumber}, which saves it and emails the customer`;
  if (input.decision === 'approve' && r.payload?.kind === 'price_ask') return `mark ${r.requested_name || r.requested_by}'s price question done: ${r.payload.what}`;
  return input.decision === 'approve'
    ? `approve ${who}, which raises the invoice${r.payload?.sendEmail === false ? '' : ' and emails it to the customer'}`
    : `reject ${who}`;
}

const dayOf = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);

// Every open delivery that "who" could mean: stops already on the board, and
// delivery orders that are not on it yet.
async function deliveriesFor(who) {
  const like = `%${who.toLowerCase()}%`;
  const { rows: jobs } = await query(
    `SELECT j.id, j.job_number, j.customer_name, j.city, j.job_date, j.order_id, o.order_number
       FROM jobs j LEFT JOIN orders o ON o.id = j.order_id
      WHERE j.status NOT IN ('done','failed','cancelled')
        AND (lower(coalesce(j.customer_name,'')) LIKE $1 OR lower(j.job_number) = lower($2) OR lower(coalesce(o.order_number,'')) = lower($2)
             OR j.order_id IN (SELECT order_id FROM invoices WHERE upper(number) = upper($2)))
      ORDER BY j.id DESC LIMIT 8`, [like, who]);
  const { rows: orders } = await query(
    `SELECT o.id, o.order_number, o.name, o.city, o.delivery_date, o.delivery_method, o.address
       FROM orders o
      WHERE o.status NOT IN ('delivered','cancelled','refunded')
        AND (lower(coalesce(o.name,'')) LIKE $1 OR lower(o.order_number) = lower($2)
             OR o.id IN (SELECT order_id FROM invoices WHERE upper(number) = upper($2)))
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.order_id = o.id AND j.status NOT IN ('done','failed','cancelled'))
      ORDER BY (o.delivery_method = 'delivery') DESC, o.id DESC LIMIT 8`, [like, who]);
  // A pickup is only worth mentioning when there is no delivery at all.
  const delivering = orders.filter((o) => o.delivery_method === 'delivery');
  return { jobs, orders: delivering, pickups: jobs.length || delivering.length ? [] : orders };
}

async function dispatchOrder(input, ctx, said) {
  const who = String(input.who || '').trim();
  if (who.length < 2) return { error: 'Whose delivery?' };
  const { listDriverOptions } = await import('./manager-actions');
  const want = String(input.driver_name || '').trim().toLowerCase();
  const drivers = want ? (await listDriverOptions()).filter((d) => String(d.name || '').toLowerCase().includes(want)) : [];
  if (!drivers.length) return { error: `I do not have a driver called ${input.driver_name}.` };
  if (drivers.length > 1) return { error: `More than one driver matches ${input.driver_name}: ${drivers.map((d) => d.name).join(', ')}. Which one?` };
  const driver = drivers[0];
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(input.date || '') ? input.date : null;

  const { jobs, orders, pickups } = await deliveriesFor(who);
  const found = [
    ...jobs.map((j) => ({ job: j, label: `${j.job_number}${j.order_number ? ` (${j.order_number})` : ''}, ${j.customer_name || 'no name'}${j.city ? `, ${j.city}` : ''}` })),
    ...orders.map((o) => ({ order: o, label: `${o.order_number}, ${o.name}${o.city ? `, ${o.city}` : ''}` }))
  ];
  if (!found.length) {
    if (pickups.length) return { error: `${pickups[0].order_number} for ${pickups[0].name} is down as a pickup, not a delivery. Change it to delivery with an address first.` };
    // Say what they DO have, or he is left guessing why.
    const { rows: [last] } = await query(
      `SELECT order_number, name, status, delivery_method FROM orders
        WHERE lower(coalesce(name,'')) LIKE $1 OR lower(order_number) = lower($2) ORDER BY id DESC LIMIT 1`,
      [`%${who.toLowerCase()}%`, who]).catch(() => ({ rows: [] }));
    const why = last ? ` Their latest, ${last.order_number} for ${last.name}, is ${String(last.status).replace(/_/g, ' ')}${last.delivery_method === 'pickup' ? ', a pickup' : ''}.` : '';
    return { error: `There is no open delivery for ${who}.${why}` };
  }
  if (found.length > 1) return { error: `More than one delivery matches ${who}: ${found.map((f) => f.label).join('; ')}. Which one?` };

  const hit = found[0];
  const today = torontoToday();
  const booked = dayOf(hit.job?.job_date || hit.order?.delivery_date);
  const date = asked || (booked && booked >= today ? booked : today);
  // A practice call looks everything up for real and changes nothing.
  if (ctx.dry) return { ok: true, said: `${driver.name} would have ${hit.label} on ${date === today ? 'today' : date}` };

  let stop;
  const orderId = hit.job?.order_id || hit.order?.id || null;
  if (orderId) {
    // Same function as "assign" on the Orders screen, so order and board agree.
    const { assignDelivery } = await import('./drivers');
    const r = await assignDelivery(orderId, { deliveryDate: date, driverId: driver.id });
    if (r && r.board?.ok) stop = r.board.job;
    else if (!hit.job) return { error: r?.board?.reason || 'That order is not set as a delivery, so I could not put it on the board.' };
  }
  if (!stop) {
    const { assignJob } = await import('./jobs');
    try { await assignJob(hit.job.id, { driverId: driver.id, jobDate: date }, { name: 'Manager' }); }
    catch (e) { return { error: e.message || 'That did not work.' }; }
    stop = hit.job.job_number;
  }
  const name = hit.job?.customer_name || hit.order?.name || who;
  const line = `${driver.name} has ${name}'s delivery, stop ${stop}, on ${date === today ? 'today' : date}`;
  await said(ctx.callId, ctx.dept, 'dispatch_order', line, { stop, driver: driver.name, date });
  return { ok: true, said: line };
}

export async function runToolCmd(name, input, ctx, said) {
  if (name === 'dispatch_order') return dispatchOrder(input, ctx, said);

  const approvals = await import('./invoice-approvals');
  if (name === 'pending_approvals') {
    const list = (await approvals.listApprovals(APPROVER, { admin: true, limit: 40 })).filter((r) => r.status === 'pending');
    const { rows } = list.length
      ? await query('SELECT * FROM invoice_approval_requests WHERE id = ANY($1::int[]) ORDER BY requested_at', [list.map((r) => Number(r.id))])
      : { rows: [] };
    return {
      count: rows.length,
      // Without this it goes hunting through every invoice the rep ever raised.
      note: rows.length
        ? 'This is the whole list of what is waiting for him.'
        : 'Nothing is waiting for his approval. Say that in one sentence and stop: do not search invoices or customers for it.',
      waiting: rows.map((r) => ({
        approval_id: r.id, askedBy: r.requested_name || r.requested_by, customer: r.customer, total: Number(r.total),
        why: r.reason, repNote: r.rep_note || null,
        items: (r.payload?.items || []).map((i) => `${i.description} ${money(Number(i.amount) || 0)}`)
      }))
    };
  }
  if (name === 'decide_approval') {
    const row = await approvalRow(input.approval_id);
    if (!row) return { error: 'I cannot find that request. Check pending_approvals.' };
    const rep = row.requested_name || row.requested_by;
    try {
      if (input.decision === 'approve') {
        const r = await approvals.approveRequest(row.id, APPROVER, { note: input.note || '' });
        const line = r.done ? `marked ${rep}'s price question done`
          : row.payload?.kind === 'invoice_edit' ? `approved ${rep}'s change to ${row.payload.invoiceNumber}; it is saved`
            : `approved ${rep}'s sale to ${row.customer}; invoice ${r.invoice?.number} is raised`;
        await said(ctx.callId, ctx.dept, 'decide_approval', line, { approval: row.id, invoice: r.invoice?.number });
        return { ok: true, said: line };
      }
      await approvals.rejectRequest(row.id, APPROVER, { note: input.note || '' });
      const line = `rejected ${rep}'s sale to ${row.customer}`;
      await said(ctx.callId, ctx.dept, 'decide_approval', line, { approval: row.id });
      return { ok: true, said: line };
    } catch (e) {
      return { error: e.message || 'That did not work.' };
    }
  }
  return { error: 'Unknown tool.' };
}
