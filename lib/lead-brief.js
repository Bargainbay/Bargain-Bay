// The two or three facts a rep wants before ringing somebody, put together from what the
// receptionist, the website forms and the lead record already hold. Nothing is invented.
import { query } from './db';
import { money } from './constants';

const ten = (c) => `right(regexp_replace(coalesce(${c},''), '\\D', '', 'g'), 10)`;
const rows = (sql, params) => query(sql, params).then((r) => r.rows)
  .catch((e) => { console.error('lead brief', e.message); return []; });
const short = (s, max = 220) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const noteLine = (note, label) => String(note || '').split('\n').find((l) => l.startsWith(`${label}:`))?.slice(label.length + 1).trim() || '';

// Tasks the system raises itself. Nobody rang and nobody asked for these units.
export const PROMPT_TITLE = '^((URGENT|HOT) )*(New arrival for|Cheaper one for|Price drop on|Truck in|Short update for|Quote )';

const day = (at) => new Date(at).toLocaleDateString('en-US', { timeZone: 'America/Toronto', month: 'short', day: 'numeric' });

/** A lead note cut down to what the person did. */
export function whatTheyDid(note) {
  const cart = String(note || '').match(/(\$[\d,.]+)\.\s*Left in their cart and did not check out:\s*(.+?)(?:\.\s*Reach out|$)/s);
  if (cart) return `Left in their cart (${cart[1]}): ${short(cart[2], 160)}. Call or personal email only`;
  return short(note);
}

/** What they actually did or said, or '' when we hold nothing about this number. */
export async function leadBrief(digits) {
  const [task] = await rows(
    `SELECT t.title, t.note FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE ${ten('c.phone')} = $1 AND t.done_at IS NULL AND t.created_by IN ('phone receptionist','web:visit')
        AND t.title !~ $2
      ORDER BY t.id DESC LIMIT 1`, [digits, PROMPT_TITLE]);
  const out = [];
  if (task) {
    const what = task.title.replace(/^((URGENT|HOT) )+/, '').replace(/^Call back \([^)]*\):\s*/, '');
    if (what && what !== 'see note') out.push(short(what));
    const again = [...String(task.note || '').matchAll(/^Called again: (.+)$/gm)].pop()?.[1];
    if (again) out.push(`Called again: ${short(again, 140)}`);
    const skus = noteLine(task.note, 'Units asked about').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 3);
    if (skus.length) {
      const held = await rows('SELECT sku, make, category, price FROM products WHERE upper(sku) = ANY($1)', [skus.map((s) => s.toUpperCase())]);
      out.push(`Asked about: ${skus.map((s) => {
        const p = held.find((x) => x.sku.toUpperCase() === s.toUpperCase());
        return p ? `${[p.make, p.category].filter(Boolean).join(' ')} ${p.price ? money(Number(p.price)) : ''} (${s})`.replace(/\s+/g, ' ') : s;
      }).join('; ')}`);
    }
    for (const [label, say] of [['Order', 'Order'], ['Best time', 'Best time'], ['How ready to buy', 'Ready to buy']]) {
      const v = noteLine(task.note, label);
      if (v) out.push(`${say}: ${short(v, 80)}`);
    }
  }
  if (!out.length) {
    const [lead] = await rows(
      `SELECT l.wanted, a.notes, a.occurred_at
         FROM leads l LEFT JOIN LATERAL (
           SELECT notes, occurred_at FROM lead_activities WHERE lead_id = l.id AND kind = 'inbound' AND COALESCE(notes,'') <> ''
              AND notes !~ 'New arrival for|Cheaper one for|Price drop on' ORDER BY occurred_at DESC, id DESC LIMIT 1) a ON true
        WHERE ${ten('l.phone')} = $1 ORDER BY (a.notes IS NULL), l.id DESC LIMIT 1`, [digits]);
    if (lead?.notes) out.push(`${day(lead.occurred_at)}: ${whatTheyDid(lead.notes)}`);
    else if (lead?.wanted) out.push(`Wants: ${short(lead.wanted)}`);
  }
  return out.join(' · ');
}
