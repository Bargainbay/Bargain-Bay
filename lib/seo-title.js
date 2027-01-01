// The <title> of a product page. Google cuts a title at about 60-65 characters, so the model and
// condition must fit inside that. The full product name stays on the page itself.
export const TITLE_MAX = 65;
const BRAND = ' | Bargain Bay';

export function productPageTitle({ name, make, category, model, condition }) {
  const has = (s) => s.toLowerCase().includes(String(model || '').toLowerCase());
  const cond = condition ? ` (${condition})` : '';
  const full = (has(name) ? name : `${name} ${model}`).trim();
  const short = [make, category || 'Appliance', model].filter(Boolean).join(' ');
  const base = (full + cond).length <= TITLE_MAX ? full : short;
  if ((base + cond + BRAND).length <= TITLE_MAX) return base + cond + BRAND;
  return (base + cond).length <= TITLE_MAX ? base + cond : base;
}
