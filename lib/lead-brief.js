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

/** "Wants: …" and the details under it, or '' when we hold nothing about this number. */
export async function leadBrief(digits) {
  const [task] = await rows(
    `SELECT t.title, t.note FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE ${ten('c.phone')} = $1 AND t.done_at IS NULL AND t.created_by IN ('phone receptionist','web:visit')
      ORDER BY t.id DESC LIMIT 1`, [digits]);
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
      `SELECT l.wanted,
              (SELECT a.notes FROM lead_activities a WHERE a.lead_id = l.id AND COALESCE(a.notes,'') <> ''
                  AND COALESCE(a.by_name,'') <> 'Manager (AI)' ORDER BY a.occurred_at DESC, a.id DESC LIMIT 1) AS last_note
         FROM leads l WHERE ${ten('l.phone')} = $1 ORDER BY l.id DESC LIMIT 1`, [digits]);
    const text = lead?.wanted ? `Wants: ${lead.wanted}` : lead?.last_note;
    if (text) out.push(short(text));
  }
  return out.join(' · ');
}
