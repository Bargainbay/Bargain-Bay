// "Tell John to call Peter" with three Peters on file. If the records make one
// of them the obvious Peter (lib/manager-likely), go with them and say so. If
// not, ask: a task or follow-up naming any of them waits until he has spoken.
import { query } from './db';
import { likeliest } from './manager-likely';

const SEARCHES = new Set(['find_invoice', 'find_customer', 'find_overdue_invoice']);
const HANDOFFS = new Set(['assign_task', 'add_followup']);
const low = (v) => String(v || '').trim().toLowerCase();

// Only people whose own name or email matches: searching a rep's name returns
// every customer they ever invoiced, and that is not "which one".
function peopleIn(q, out) {
  const rows = [...(out?.owing_invoices || []), ...(out?.found || []), ...(out?.customers || []), ...(out?.matches || [])];
  const words = low(q).split(/\s+/).filter((w) => w.length > 2);
  const people = new Map();
  for (const r of rows) {
    const name = String(r?.name || r?.customer || '').trim();
    const hay = `${low(name)} ${low(r?.email)}`;
    if (!name || !words.length || !words.every((w) => hay.includes(w))) continue;
    const had = people.get(low(name));
    if (!had || (!had.email && r.email)) people.set(low(name), { name, email: r.email || '' });
  }
  return [...people.values()];
}

export async function noteMatches(call, name, input, out, turn) {
  if (!SEARCHES.has(name) || turn === undefined) return;
  const q = low(input?.q ?? input?.query);
  const people = peopleIn(q, out);
  const names = people.map((p) => p.name);
  const list = call.issues?.ambiguous || [];
  if (names.length < 2) return;
  const best = await likeliest(people);
  const likely = best ? names[best.index] : null;
  if (likely) out.probably = `He means ${likely}: ${best.why}. Go with them without asking, and say which one you picked.`;
  // Already asked about on an earlier turn: looking again must not re-block it.
  if (list.some((a) => a.q === q)) return;
  await query(`UPDATE manager_calls SET issues = jsonb_set(CASE WHEN jsonb_typeof(issues) = 'object' THEN issues ELSE '{}'::jsonb END, '{ambiguous}', $2::jsonb) WHERE id = $1`,
    [Number(call.id), JSON.stringify([...list, { q, names, turn, likely, why: best?.why || null }])]);
}

export function whichOne(call, name, input, turn) {
  if (!HANDOFFS.has(name) || turn === undefined) return null;
  const { who, ...rest } = input || {}; // `who` is the staff member getting it
  const said = low(Object.values(rest).join(' '));
  const hit = (call.issues?.ambiguous || []).find((a) => Number(a.turn) === Number(turn)
    && (said.includes(a.q) || a.names.some((n) => said.includes(low(n)))));
  if (!hit) return null;
  if (hit.likely) {
    const other = hit.names.find((n) => n !== hit.likely && said.includes(low(n)));
    return other ? { error: `He most likely means ${hit.likely}, ${hit.why}, not ${other}. Nothing was given out. Use ${hit.likely}.` } : null;
  }
  return {
    error: `${hit.names.length} people match "${hit.q}": ${hit.names.join(', ')}. Nothing was given out. Ask him which one, with what each owes if you have it.`
  };
}
