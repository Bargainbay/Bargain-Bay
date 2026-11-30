// One definition of "what category is this unit". No imports: runs on the server
// (inventory read, tracker import) and is safe in the browser.
//
// The tracker's Category column is typed by hand and by RS Ops, so one kind of
// appliance arrived spelled several ways ("Laundry Centre" / "Laundry Center",
// "Pedestal" / "Laundry Pedestal"). The collections matched one spelling, so
// laundry centres were missing from Washers & Dryers (2026-11-30). A known
// spelling collapses to one name; a name we don't know is only trimmed, never
// guessed at, so a new category still shows up.
const NAMES = [
  'Refrigerator', 'Freezer', 'Beverage Center', 'Wine Cooler', 'Refrigerator Accessories',
  'Washer', 'Dryer', 'Laundry Centre', 'Washer Dryer Combo', 'All in One', 'Laundry Pedestal', 'Air Dresser',
  'Dishwasher', 'Range', 'Wall Oven', 'Warming Drawer', 'Cooktop',
  'Microwave', 'Range Hood', 'Range Hood Accessories',
  'Massage Chair', 'Television', 'Small Appliance', 'Vacuum', 'Air Conditioner', 'Dehumidifier',
  'Air Purifier', 'Water Dispenser', 'Other'
];
const ALIASES = {
  'refrigerators': 'Refrigerator', 'fridge': 'Refrigerator',
  'stove': 'Range', 'range / stove': 'Range', 'microwave / otr': 'Microwave',
  'laundry center': 'Laundry Centre',
  'washer/dryer combo': 'Washer Dryer Combo', 'washer / dryer combo': 'Washer Dryer Combo',
  'washer-dryer combo': 'Washer Dryer Combo', 'washer dryer combination': 'Washer Dryer Combo',
  'pedestal': 'Laundry Pedestal',
  'tv': 'Television', 'televisions': 'Television',
  'carpet cleaner': 'Vacuum',
  'appliance': 'Other'
};
const fold = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const BY_FOLD = new Map([...NAMES.map((n) => [fold(n), n]), ...Object.entries(ALIASES)]);

// Only for a row filed under nothing useful ("Other", "Appliance", blank): what
// the title or model number plainly says it is. A specific category is never overridden.
const FROM_TEXT = [
  [/\b(styler|steam closet|clothing care)\b/i, 'Air Dresser'],
  [/\bpedestal\b/i, 'Laundry Pedestal'],
  [/\b(refrigerator|fridge|freezer)\b.*\b(pairing|trim) kit\b/i, 'Refrigerator Accessories']
];
const PEDESTAL_MODEL = /^EL?PWD\d/i; // Electrolux pedestals, often titled with the model number only

export function normalizeCategory(raw, { title = '', model = '' } = {}) {
  const s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  const known = BY_FOLD.get(fold(s)) || s;
  if (known && known !== 'Other') return known;
  const found = FROM_TEXT.find(([re]) => re.test(title));
  if (found) return found[1];
  if (PEDESTAL_MODEL.test(String(model).trim())) return 'Laundry Pedestal';
  return known;
}
