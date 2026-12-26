// RS Ops, asked live: where a unit is, what is in each queue, what the crew did.
const S = (properties = {}) => ({ type: 'object', properties, required: [] });

export const TOOLS_P = [
  { name: 'rsops_look', description: 'Read only, live from RS Ops (the warehouse and refurb app): find a unit by SKU, model or serial (status, lot, client, who last touched it), how many units sit in each queue (repair, cleaning, QA, parts...), and what each cleaner and tech did on a day. Use for any question about the warehouse floor.', input_schema: S({ q: { type: 'string', description: 'SKU, model or serial. Leave out for queues and crew only.' }, day: { type: 'string', description: 'YYYY-MM-DD for crew activity. Default today.' } }) }
];
export const NAMES_P = new Set(TOOLS_P.map((t) => t.name));

export async function runToolP(name, input = {}, ctx = {}) {
  const key = process.env.RSOPS_INTAKE_KEY;
  if (!key) return { error: 'RS Ops is not connected here.' };
  const base = (process.env.RSOPS_BASE_URL || 'https://ops.rssolutions.ca').replace(/\/+$/, '');
  const params = new URLSearchParams();
  if (input.q) params.set('q', String(input.q).slice(0, 80));
  if (input.day) params.set('day', String(input.day));
  try {
    const res = await (ctx.fetch || fetch)(`${base}/api/intake/ask?${params}`, { headers: { 'x-rsops-key': key }, cache: 'no-store', signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { error: `RS Ops answered ${res.status}, so I could not look.` };
    return await res.json();
  } catch { return { error: 'RS Ops did not answer.' }; }
}
