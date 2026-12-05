// Subcategory ("type") classifier — SecondShop-style shopping depth derived
// from data we already have: the spec configuration (data/specs.json) plus the
// unit's title. Returns a display label like "French Door" or "Front Load",
// or null when the unit doesn't declare one. Client-safe (no db).

const RULES = {
  Refrigerator: [
    ['french door', 'French Door'], ['french-door', 'French Door'],
    ['side-by-side', 'Side-by-Side'], ['side by side', 'Side-by-Side'],
    ['top freezer', 'Top Freezer'], ['top-freezer', 'Top Freezer'],
    ['bottom freezer', 'Bottom Freezer'], ['bottom-freezer', 'Bottom Freezer'],
    ['4-door', 'French Door'], ['four door', 'French Door'],
    ['wine', 'Beverage & Wine'], ['beverage', 'Beverage & Wine'],
    ['undercounter', 'Compact & Bar'], ['under-counter', 'Compact & Bar'],
    ['built-in', 'Built-In'], ['column', 'Built-In'],
    ['mini', 'Compact & Bar'], ['compact', 'Compact & Bar'], ['bar fridge', 'Compact & Bar']
  ],
  Freezer: [
    ['chest', 'Chest'],
    ['upright', 'Upright'],
    ['column', 'Built-In Column'], ['built-in', 'Built-In Column'],
    ['all-freezer', 'Upright'], ['all freezer', 'Upright']
  ],
  Washer: [
    ['front load', 'Front Load'], ['front-load', 'Front Load'],
    ['top load', 'Top Load'], ['top-load', 'Top Load']
  ],
  Dryer: [
    ['heat pump', 'Heat Pump'], ['heat-pump', 'Heat Pump'],
    ['ventless', 'Ventless'], ['condens', 'Ventless'],
    [' vented', 'Vented']
  ],
  // Fuel is its own filter; type is how it goes into the kitchen.
  Range: [
    ['slide-in', 'Slide-In'], ['slide in', 'Slide-In'],
    ['freestanding', 'Freestanding'], ['free-standing', 'Freestanding']
  ],
  'Wall Oven': [
    ['microwave', 'Oven + Microwave Combo'], ['combination', 'Oven + Microwave Combo'],
    ['double', 'Double Oven'],
    ['single', 'Single Oven']
  ],
  Cooktop: [
    ['rangetop', 'Rangetop']
  ],
  'Range Hood': [
    ['under-cabinet', 'Under-Cabinet'], ['under cabinet', 'Under-Cabinet'],
    ['downdraft', 'Downdraft'], ['island', 'Island'],
    ['insert', 'Insert'], ['built-in', 'Insert'],
    ['chimney', 'Wall Mount'], ['wall-mount', 'Wall Mount'], ['wall mount', 'Wall Mount']
  ],
  Dishwasher: [
    ['commercial', 'Commercial'], ['hood-type', 'Commercial'],
    ['dishdrawer', 'DishDrawer'],
    ['portable', 'Portable'],
    ['front control', 'Front Control'], ['front-control', 'Front Control'],
    ['top control', 'Top (Hidden) Control'], ['top-control', 'Top (Hidden) Control'], ['fully integrated', 'Top (Hidden) Control'],
    ['undercounter', 'Built-In'], ['under-counter', 'Built-In'], ['built-in', 'Built-In'], ['panel-ready', 'Built-In'], ['panel ready', 'Built-In']
  ],
  Microwave: [
    ['over-the-range', 'Over-the-Range'], ['over the range', 'Over-the-Range'], ['otr', 'Over-the-Range'],
    ['built-in', 'Built-In'],
    ['countertop', 'Countertop'], ['counter-top', 'Countertop']
  ]
};

// TVs shop by screen size, not configuration.
function tvSize(text) {
  const m = text.match(/(\d{2,3})\s*(?:inch|in\b|")/);
  const n = m ? Number(m[1]) : 0;
  if (!n || n < 10 || n > 120) return null;
  if (n >= 65) return '65" & larger';
  if (n >= 50) return '50–64"';
  if (n >= 40) return '40–49"';
  return 'Under 40"';
}

export function styleFor(unit, spec) {
  const text = [spec?.configuration, unit.title, unit.model]
    .filter(Boolean).join(' ').toLowerCase().replace(/["”″]/g, '"');
  if (unit.category === 'Television') return tvSize(text.replace(/\b(\d{2,3})\s*(?:inch|in\b)/g, '$1"'));
  const rules = RULES[unit.category];
  if (!rules) return null;
  for (const [needle, label] of rules) {
    if (text.includes(needle)) return label;
  }
  return null;
}
