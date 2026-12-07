// A short name for a banner: size and kind of appliance ("33\" Side-by-Side Fridge"). The brand is shown beside it and
// the full title stays on the product page. Pure.
import { parseTitle } from './specs';

const KINDS = {
  refrigerator: 'Fridge', freezer: 'Freezer', range: 'Range', cooktop: 'Cooktop', 'wall oven': 'Wall Oven',
  washer: 'Washer', dryer: 'Dryer', 'laundry center': 'Laundry Centre', 'laundry centre': 'Laundry Centre', 'washer/dryer combo': 'Washer-Dryer Combo', 'washer dryer combo': 'Washer-Dryer Combo',
  'laundry pedestal': 'Laundry Pedestal', 'air dresser': 'Steam Closet', dishwasher: 'Dishwasher', microwave: 'Microwave',
  'range hood': 'Range Hood', 'warming drawer': 'Warming Drawer', 'beverage center': 'Beverage Centre',
  'wine cooler': 'Wine Cooler', television: 'TV', tv: 'TV', 'massage chair': 'Massage Chair'
};
// Only for a unit whose category says nothing useful. Order matters: "dishwasher" before "washer", "range hood" before "range".
const FROM_TITLE = ['steam closet', 'styler', 'vacuum', 'dishwasher', 'laundry center', 'laundry centre', 'range hood', 'microwave',
  'wall oven', 'cooktop', 'refrigerator', 'fridge', 'freezer', 'washer', 'dryer', 'range'];
const TITLE_KIND = { 'steam closet': 'Steam Closet', styler: 'Steam Closet', vacuum: 'Vacuum', 'laundry centre': 'Laundry Centre', fridge: 'Fridge' };

const has = (t, re) => re.test(t);

function kindOf(category, title) {
  const c = String(category || '').trim().toLowerCase();
  if (KINDS[c]) return KINDS[c];
  const found = FROM_TITLE.find((w) => `${c} ${title}`.includes(w));
  return found ? (TITLE_KIND[found] || KINDS[found] || null) : null;
}

function styled(kind, t) {
  if (kind === 'Fridge') {
    // Wine coolers are filed under Refrigerator on the tracker.
    if (has(t, /wine (cooler|cellar|refrigerator)/)) return 'Wine Cooler';
    if (has(t, /drawer (refrigerator|fridge)/)) return 'Drawer Fridge';
    if (has(t, /french[- ]door/)) return 'French Door Fridge';
    if (has(t, /side[- ]by[- ]side/)) return 'Side-by-Side Fridge';
    if (has(t, /(four|4)[- ]door/)) return '4-Door Fridge';
    if (has(t, /top[- ](freezer|mount)/)) return 'Top-Freezer Fridge';
    if (has(t, /bottom[- ](freezer|mount)/)) return 'Bottom-Freezer Fridge';
    if (has(t, /column/)) return 'Column Fridge';
  }
  if (kind === 'Freezer' && has(t, /column/)) return 'Column Freezer';
  if (kind === 'Range' || kind === 'Cooktop') {
    if (has(t, /induction/)) return `Induction ${kind}`;
    if (has(t, /dual[- ]fuel/)) return `Dual Fuel ${kind}`;
    if (has(t, /\bgas\b/)) return `Gas ${kind}`;
    if (has(t, /electric/)) return `Electric ${kind}`;
  }
  if (kind === 'Washer' || kind === 'Dryer') {
    if (has(t, /front[- ]load/)) return `Front-Load ${kind}`;
    if (has(t, /top[- ]load/)) return `Top-Load ${kind}`;
    if (kind === 'Dryer' && has(t, /\bgas\b/)) return 'Gas Dryer';
    if (kind === 'Dryer' && has(t, /electric/)) return 'Electric Dryer';
  }
  if (kind === 'Microwave' && has(t, /over[- ]the[- ]range/)) return 'Over-the-Range Microwave';
  if (kind === 'Vacuum') {
    if (has(t, /robot/)) return 'Robot Vacuum';
    if (has(t, /cordless/)) return 'Cordless Vacuum';
    if (has(t, /stick|ultralight/)) return 'Stick Vacuum';
  }
  return kind;
}

export function shortName(unit = {}) {
  const title = String(unit.title || '').replace(/[”″]/g, '"');
  const t = title.toLowerCase();
  const kind = kindOf(unit.category, t);
  if (!kind) {
    // Nothing recognisable: the first few words of the title, without the model number tail.
    const words = (title.split(/ [-,(] |,/)[0] || unit.model || 'Appliance').trim().split(/\s+/).slice(0, 5);
    return words.join(' ');
  }
  const width = /vacuum|closet|chair/i.test(kind) ? '' : parseTitle(title).width || '';
  return [width, styled(kind, t)].filter(Boolean).join(' ');
}
