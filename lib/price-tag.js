// What goes on a 4 x 6 price sticker for one unit. Pure: no imports, used in the browser.
const amount = (n) => (Number(n) > 0
  ? Number(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : '');

// `u` is a decorated PUBLIC unit: price is what a regular shopper pays, compareAt is retail.
// `stage` ({ banner, priceLabel }) and `was` (the price before this stage) turn it into a holiday-stage sticker.
export function priceTag(u, stage = null, was = null) {
  const model = String(u.model || '').trim();
  const make = String(u.make || '').trim();
  let name = String(u.headline || u.title || '').trim();
  if (model) name = name.split(model).join(' ');
  // The shelf category is not part of a product's name ("Ninja Small Appliance" read as one).
  name = name.replace(/\bsmall appliances?\b/gi, ' ');
  name = name.replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—,|:]+|[\s\-–—,|:]+$/g, '');
  if (make && !name.toLowerCase().includes(make.toLowerCase())) name = `${make} ${name}`.trim();
  if (!name) name = [make, u.category === 'Small Appliance' ? '' : u.category].filter(Boolean).join(' ');
  return {
    sku: String(u.id || ''),
    name,
    model,
    detail: u.detail || '',
    size: u.size || '',
    category: u.category || '',
    condition: u.condition || '',
    // No retail on file leaves the box blank to be written in; it is never guessed.
    market: amount(u.compareAt),
    price: amount(u.price),
    stage: stage ? { banner: stage.banner, priceLabel: stage.priceLabel } : null,
    was: stage && Number(was) > Number(u.price) ? amount(was) : ''
  };
}
