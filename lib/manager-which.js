// "Tell John to call Peter" with three Peters on file: ask which one. Enforced
// here because a rule in the prompt did not hold (practice call, 2026-12-07).
// A task or follow-up naming them is refused until he has spoken again.
import { query } from './db';

const SEARCHES = new Set(['find_invoice', 'find_customer', 'find_overdue_invoice']);
const HANDOFFS = new Set(['assign_task', 'add_followup']);
const low = (v) => String(v || '').trim().toLowerCase();

// Only people whose own name or email matches: searching a rep's name returns
// every customer they ever invoiced, and that is not "which one".
function peopleIn(q, out) {
  const rows = [...(out?.owing_invoices || []), ...(out?.found || []), ...(out?.customers || []), ...(out?.matches || [])];
  const words = low(q).split(/\s+/).filter((w) => w.length > 2);
  const names = new Map();
  for (const r of rows) {
    const name = String(r?.name || r?.customer || '').trim();
    const hay = `${low(name)} ${low(r?.email)}`;
    if (name && words.length && words.every((w) => hay.includes(w))) names.set(low(name), name);
  }
  return [...names.values()];
}

export async function noteMatches(call, name, input, out, turn) {
  if (!SEARCHES.has(name) || turn === undefined) return;
  const q = low(input?.q ?? input?.query);
  const names = peopleIn(q, out);
  const list = call.issues?.ambiguous || [];
  // Already asked about on an earlier turn: looking again must not re-block it.
  if (names.length < 2 || list.some((a) => a.q === q)) return;
  await query(`UPDATE manager_calls SET issues = jsonb_set(CASE WHEN jsonb_typeof(issues) = 'object' THEN issues ELSE '{}'::jsonb END, '{ambiguous}', $2::jsonb) WHERE id = $1`,
    [Number(call.id), JSON.stringify([...list, { q, names, turn }])]);
}

export function whichOne(call, name, input, turn) {
  if (!HANDOFFS.has(name) || turn === undefined) return null;
  const { who, ...rest } = input || {}; // `who` is the staff member getting it
  const said = low(Object.values(rest).join(' '));
  const hit = (call.issues?.ambiguous || []).find((a) => Number(a.turn) === Number(turn)
    && (said.includes(a.q) || a.names.some((n) => said.includes(low(n)))));
  if (!hit) return null;
  return {
    error: `${hit.names.length} people match "${hit.q}": ${hit.names.join(', ')}. Nothing was given out. Ask him which one, with what each owes if you have it.`
  };
}
