// Is this unit close enough to what somebody actually looked at to ring them about it?
// Same type, about the same size, about the same price. When we cannot tell, the answer is no.
import { specFor } from './model-specs';
import { parseTitle } from './specs';

const KINDS = {
  Refrigerator: [['specialty', /kimchi|specialty|wine|beverage/i], ['compact', /compact|\bmini\b/i], ['french', /french[ -]?door/i],
    ['side', /side[ -]by[ -]side/i], ['top', /top[ -](freezer|mount)/i], ['bottom', /bottom[ -](freezer|mount)/i], ['upright', /upright|column|all[ -]refrigerator/i]],
  Freezer: [['chest', /chest/i], ['upright', /upright/i]],
  Range: [['dual', /dual[ -]fuel/i], ['gas', /\bgas\b/i], ['electric', /electric|induction/i]],
  Cooktop: [['gas', /\bgas\b/i], ['electric', /electric|induction/i]],
  Dryer: [['gas', /\bgas\b/i], ['electric', /electric/i]],
  Washer: [['front', /front[ -]?load/i], ['top', /top[ -]?load/i]]
};
const NEEDS_SIZE = ['Refrigerator', 'Freezer'];

export const kindOf = (category, text) => (KINDS[category] || []).find(([, re]) => re.test(String(text || '')))?.[0] || '';

export function sizeOf(u) {
  const t = parseTitle(u.title || u.text);
  const s = u.model ? specFor(u) : null;
  return {
    cuft: parseFloat(t.capacity || s?.capacity) || 0,
    width: parseFloat(s?.width_in || u.widthIn || t.width) || 0
  };
}

/**
 * ref: {category, title, model?, price} — a unit they looked at, or what they said they wanted.
 * `low` and `high` are the price band as a share of ref.price.
 */
export function fits(ref, unit, { low = 0.75, high = 1.25 } = {}) {
  if (!ref?.category || unit.category !== ref.category) return false;
  const price = Number(unit.price);
  if (!(price > 0) || !(Number(ref.price) > 0) || price < ref.price * low || price > ref.price * high) return false;

  const a = kindOf(ref.category, ref.title);
  const b = kindOf(unit.category, `${unit.title || ''} ${(unit.model && specFor(unit)?.configuration) || ''}`);
  if (a ? a !== b : ['specialty', 'compact'].includes(b)) return false;

  const x = sizeOf(ref); const y = sizeOf(unit);
  if (x.cuft && y.cuft) return Math.abs(x.cuft - y.cuft) <= x.cuft * 0.15;
  if (x.width && y.width) return Math.abs(x.width - y.width) <= 2;
  // Standard-width appliances can be matched without a size; fridges and freezers cannot, once we know theirs.
  return !(NEEDS_SIZE.includes(ref.category) && (x.cuft || x.width));
}

/** "under $400", "budget 600", "up to $1,200" -> the number, else 0. */
export function budgetOf(text) {
  const m = String(text || '').match(/(?:under|below|up to|max(?:imum)?|budget(?: of| is)?|around|about|less than)\s*\$?\s*([\d,]{3,6})\b|\$\s*([\d,]{3,6})\b/i);
  return m ? Number((m[1] || m[2]).replace(/,/g, '')) : 0;
}
