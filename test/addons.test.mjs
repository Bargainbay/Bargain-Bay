// Installation and haul-away as add-ons to an online order (lib/addons.js), the owner's
// price overrides, and the real /api/checkout route end to end.
//
// What must hold: prices are the rate sheet; an add-on is only offered on a delivery order, on
// our own units, on the kind of appliance it is defined for; the SERVER prices it (a tampered
// price or an add-on that does not belong is dropped, never charged); add-ons carry HST, ride
// inside the order subtotal (so the inferred delivery fee is untouched by them), and reach dispatch as
// service lines that say "install" / "haul-away".
import { suite, test, assert, equal } from './_harness.mjs';
import { sharedCheckoutDb } from './shared-checkout-db.mjs';
import { query } from '../lib/db.js';
import { ADDONS, addonsFor, priceAddons, addonPrice, starterRowsFromAddons } from '../lib/addons.js';
import { loadAddonOverrides } from '../lib/addon-prices.js';
import { saveService, addStarterServices, listServices } from '../lib/sales-services.js';
import { isHaulAwayLine, isInstallLine, isDoorRemovalLine } from '../lib/constants.js';
import { POST } from '../app/api/checkout/route.js';
import { saveBuildRules } from '../lib/build-bundle.js';

const unit = (id, category, extra = {}) => ({ id, category, make: 'LG', model: 'X1', title: `${category} ${id}`, ...extra });
const fridge = unit('F1', 'Refrigerator');
const dw = unit('D1', 'Dishwasher');
const washer = unit('W1', 'Washer');
const range = unit('R1', 'Range');

suite('add-ons — the rate sheet, and who is offered what');

test('prices are the Delivery Rate Sheet 2026', () => {
  const p = Object.fromEntries(ADDONS.map((a) => [a.key, a.price]));
  equal(p, { haul_away: 19.99, fridge_door_removal: 19.99, home_door_removal: 19.99, laundry_install: 39.99, laundry_stack: 74.99, dishwasher_install: 119.99, wall_oven_install: 174.99,
    fridge_waterline_existing: 24.99, fridge_waterline_new: 149.99, gas_install: 249.99, otr_install: 124.99 });
});

test('every add-on is read by dispatch as an install, a haul-away or a door removal', () => {
  for (const a of ADDONS) {
    const text = `${a.name} — x (SKU)`;
    const read = a.key === 'haul_away' ? isHaulAwayLine : a.key.endsWith('door_removal') ? isDoorRemovalLine : isInstallLine;
    assert(read('service', text), a.key);
  }
});

test('offered by kind of appliance, and only on a delivery order', () => {
  const keys = (u, m = 'delivery') => addonsFor(u, { deliveryMethod: m }).map((a) => a.key).sort().join();
  equal(keys(dw), 'dishwasher_install,haul_away,home_door_removal');
  equal(keys(fridge), 'fridge_door_removal,fridge_waterline_existing,fridge_waterline_new,haul_away,home_door_removal');
  equal(keys(washer), 'haul_away,home_door_removal,laundry_install,laundry_stack');
  equal(keys(range), 'gas_install,haul_away,home_door_removal');
  equal(keys(unit('T1', 'Television')), '', 'a TV is offered nothing');
  equal(keys(dw, 'pickup'), '', 'nothing on a pickup order');
});

test('a seller’s unit and a Vesta unit are never offered an install or a haul-away', () => {
  equal(addonsFor(unit('MP-1-0001', 'Dishwasher', { marketplace: true })).length, 0);
  equal(addonsFor(unit('VS-123', 'Dishwasher')).length, 0);
});

suite('add-ons — priced from scratch');

test('a valid selection is priced; wrong kind, unknown, duplicate and not-in-cart are dropped', () => {
  const r = priceAddons([
    { sku: 'D1', key: 'dishwasher_install' }, { sku: 'D1', key: 'haul_away' },
    { sku: 'F1', key: 'dishwasher_install' },      // not a fridge add-on
    { sku: 'D1', key: 'dishwasher_install' },      // duplicate
    { sku: 'D1', key: 'free_everything' },         // unknown
    { sku: 'GHOST', key: 'haul_away' }             // not in the cart
  ], [fridge, dw]);
  equal(r.total, 139.98); equal(r.lines.length, 2); equal(r.dropped.length, 4);
  assert(r.lines.every((l) => l.kind === 'service'));
});

test('two alternatives from one group are refused: waterline existing OR new, plain laundry OR stacking', () => {
  const a = priceAddons([{ sku: 'F1', key: 'fridge_waterline_existing' }, { sku: 'F1', key: 'fridge_waterline_new' }], [fridge]);
  equal(a.lines.length, 1); equal(a.total, 24.99);
  const b = priceAddons({ W1: ['laundry_install', 'laundry_stack'] }, [washer]);
  equal(b.lines.length, 1);
});

test('the owner can change a price or switch one off in the catalog; a missing row keeps the sheet price', () => {
  const hv = ADDONS.find((a) => a.key === 'haul_away');
  equal(addonPrice(hv, {}), 19.99);
  equal(addonPrice(hv, { 'Haul-away': { price: 35, active: true } }), 34.99);
  equal(addonPrice(hv, { 'Haul-away': { price: null, active: true } }), 19.99, 'a blank catalog price falls back to the sheet');
  equal(addonPrice(hv, { 'Haul-away': { price: 35, active: false } }), null);
  equal(addonsFor(dw, { priceOverrides: { 'Haul-away': { active: false } } }).map((a) => a.key).join(), 'home_door_removal,dishwasher_install');
});

suite('add-ons — the catalog');

test('the starting list carries the rate sheet and a second press adds nothing and overwrites nothing', async () => {
  await sharedCheckoutDb();
  await query('DELETE FROM services');
  const first = await addStarterServices();
  assert(first.added >= ADDONS.length + 3);
  const list = await listServices();
  const get = (n) => list.find((s) => s.name === n);
  equal(get('Delivery – Zone B').defaultPrice, 139.99);
  equal(get('Haul-away').defaultPrice, 19.99); equal(get('Haul-away').internalCost, 0);
  equal(get('Dishwasher installation (basic, uninstall + install)').defaultPrice, 119.99);
  equal(get('Dishwasher installation (basic, uninstall + install)').internalCost, null, 'no invented cost');
  await saveService({ ...get('Haul-away'), defaultPrice: '24.99' });
  equal((await addStarterServices()).added, 0);
  equal((await listServices()).find((s) => s.name === 'Haul-away').defaultPrice, 24.99);
  equal(starterRowsFromAddons().length, ADDONS.length);
});

test('an earlier starting list is tidied: a blank price is filled, the two retired names are switched off', async () => {
  await sharedCheckoutDb();
  await query('DELETE FROM services');
  await saveService({ name: 'Haul-away', defaultPrice: '', internalCost: '0', costBasis: 'unit' });
  await saveService({ name: 'Installation – standard', defaultPrice: '', costBasis: 'appliance' });
  await addStarterServices();
  const list = await listServices({ includeInactive: true });
  equal(list.find((s) => s.name === 'Haul-away').defaultPrice, 19.99);
  equal(list.find((s) => s.name === 'Installation – standard').active, false);
});

suite('add-ons — the real /api/checkout');

let n = 0;
const call = (body) => POST(new Request('http://localhost/api/checkout', {
  method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.7.0.${++n}` },
  body: JSON.stringify({ email: `addon${n}@gmail.com`, name: 'Buyer', phone: `41677${String(70000 + n)}`, paymentMethod: 'etransfer',
    address: '1 Main St', city: 'Pickering', postal: 'L1V 1A1', ...body })
}));
async function seedUnits(tag) {
  const dwSku = `ADW-${tag}`; const frSku = `AFR-${tag}`;
  await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, active) VALUES ($1,'Bosch','SHE','Dishwasher','Bosch dishwasher','Refurbished',500,250,true)`, [dwSku]);
  await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, active) VALUES ($1,'LG','LRMV','Refrigerator','LG fridge','Refurbished',800,400,true)`, [frSku]);
  return { dwSku, frSku };
}
const order = async (num) => (await query('SELECT * FROM orders WHERE order_number = $1', [num])).rows[0];

test('delivery order: add-ons are service lines inside the subtotal, HST applies, the delivery fee is untouched, the invoice matches', async () => {
  await sharedCheckoutDb(); await query('DELETE FROM services');
  // A fridge and a dishwasher earn the build-your-own saving; this test is about add-ons.
  await saveBuildRules({ enabled: false });
  const { dwSku, frSku } = await seedUnits('A');
  const res = await call({ skus: [dwSku, frSku], deliveryMethod: 'delivery', addons: [
    { sku: dwSku, key: 'dishwasher_install' }, { sku: dwSku, key: 'haul_away' }, { sku: frSku, key: 'fridge_waterline_new' }] });
  equal(res.status, 200);
  const o = await order((await res.json()).orderNumber);
  // goods 1300 + add-ons (120 + 20 + 150) = 1590; delivery 95 (no distance key in tests: Zone A, unverified); HST on 1685
  equal(Number(o.subtotal), 1589.95);
  const fee = Number(o.total) - Number(o.subtotal) - Number(o.hst);
  equal(Math.round(fee * 100), 9499, 'delivery fee, as every reader infers it, is untouched');
  equal(Number(o.hst), Math.round(1684.94 * 0.13 * 100) / 100);
  const lines = (await query(`SELECT sku, title, price, kind FROM order_items WHERE order_id = $1 ORDER BY id`, [o.id])).rows;
  equal(lines.filter((l) => l.kind === 'service').length, 3);
  assert(lines.filter((l) => l.kind === 'service').every((l) => l.sku === null));
  assert(lines.some((l) => isHaulAwayLine(l.kind, l.title)) && lines.some((l) => isInstallLine(l.kind, l.title)));
  const inv = (await query(`SELECT total FROM invoices WHERE order_id = $1`, [o.id])).rows;
  equal(inv.length, 1); equal(Number(inv[0].total), Number(o.total));
  await saveBuildRules({});
});

test('a pickup order is never charged an add-on, whatever the browser sent', async () => {
  await sharedCheckoutDb();
  const { dwSku } = await seedUnits('B');
  const res = await call({ skus: [dwSku], deliveryMethod: 'pickup', addons: [{ sku: dwSku, key: 'dishwasher_install', price: 0 }] });
  equal(res.status, 200);
  const o = await order((await res.json()).orderNumber);
  equal(Number(o.subtotal), 499.99);
  equal((await query(`SELECT count(*)::int AS n FROM order_items WHERE order_id = $1 AND kind = 'service'`, [o.id])).rows[0].n, 0);
});

test('a bad add-on is dropped, the sale still goes through, and a catalog price change is honoured', async () => {
  await sharedCheckoutDb(); await query('DELETE FROM services');
  const { dwSku } = await seedUnits('C');
  await saveService({ name: 'Haul-away', defaultPrice: '34.99', costBasis: 'unit' });
  equal((await loadAddonOverrides())['Haul-away'].price, 34.99);
  const res = await call({ skus: [dwSku], deliveryMethod: 'delivery', addons: [
    { sku: dwSku, key: 'otr_install' }, { sku: dwSku, key: 'haul_away' }, { sku: 'NOPE', key: 'haul_away' }] });
  equal(res.status, 200);
  const o = await order((await res.json()).orderNumber);
  equal(Number(o.subtotal), 534.98, 'only the haul-away, at the owner’s $34.99');
  // and switched off, it is not offered or charged
  await query(`UPDATE services SET active = false WHERE name = 'Haul-away'`);
  const res2 = await call({ skus: [(await seedUnits('D')).dwSku], deliveryMethod: 'delivery', addons: [{ sku: 'ADW-D', key: 'haul_away' }] });
  equal(Number((await order((await res2.json()).orderNumber)).subtotal), 499.99);
});

suite('delivery priced by distance — the real /api/checkout');

// Google's Routes API is stubbed: drivingKm() reads routes[0].distanceMeters.
async function withDistance(meters, fn) {
  const realFetch = globalThis.fetch; const realKey = process.env.GOOGLE_MAPS_SERVER_KEY;
  process.env.GOOGLE_MAPS_SERVER_KEY = 'test-key';
  globalThis.fetch = async (url, init) => String(url).includes('routes.googleapis.com')
    ? new Response(JSON.stringify(meters == null ? {} : { routes: [{ distanceMeters: meters }] }), { status: 200 })
    : realFetch(url, init);
  try { return await fn(); } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.GOOGLE_MAPS_SERVER_KEY; else process.env.GOOGLE_MAPS_SERVER_KEY = realKey;
  }
}
const feeOf = (o) => Math.round((Number(o.total) - Number(o.subtotal) - Number(o.hst)) * 100) / 100;

test('delivery is charged by zone: 30 km $95, 68 km $140, 120 km $225, 180 km $285', async () => {
  await sharedCheckoutDb(); await query('DELETE FROM services');
  for (const [i, [km, fee]] of [[30, 94.99], [68, 139.99], [120, 224.99], [180, 284.99]].entries()) {
    const { dwSku } = await seedUnits(`Z${i}`);
    await withDistance(km * 1000, async () => {   // the lookup cache is keyed by address, so each loop uses its own
      const res = await call({ skus: [dwSku], deliveryMethod: 'delivery', address: `${100 + i} Zone Rd`, city: 'Town', postal: 'L1V 1A1' });
      equal(res.status, 200);
      equal(feeOf(await order((await res.json()).orderNumber)), fee, `${km} km`);
    });
  }
});

test('an unmeasurable address is Zone A and the invoice says to check it', async () => {
  await sharedCheckoutDb(); await query('DELETE FROM services');
  const { dwSku } = await seedUnits('ZU');
  await withDistance(null, async () => {
    const res = await call({ skus: [dwSku], deliveryMethod: 'delivery', address: '9 Nowhere Ln', city: 'Nowhere' });
    equal(res.status, 200);
    const o = await order((await res.json()).orderNumber);
    equal(feeOf(o), 94.99);
    const inv = (await query('SELECT memo FROM invoices WHERE order_id = $1', [o.id])).rows[0];
    assert(/NOT VERIFIED/.test(inv.memo), 'flagged for staff');
  });
});

test('the owner\'s catalog price for a zone is what checkout charges', async () => {
  await sharedCheckoutDb(); await query('DELETE FROM services');
  await saveService({ name: 'Delivery – Zone B', defaultPrice: '149.99', costBasis: 'order' });
  const { dwSku } = await seedUnits('ZC');
  await withDistance(70000, async () => {
    const res = await call({ skus: [dwSku], deliveryMethod: 'delivery', address: '7 Catalog Ct', city: 'Town', postal: 'L1V 1A1' });
    equal(feeOf(await order((await res.json()).orderNumber)), 149.99);
  });
});

test('goods over $5,000 ship free within 150 km, and not beyond it', async () => {
  await sharedCheckoutDb(); await query('DELETE FROM services');
  await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, active) VALUES ('BIG-1','Sub-Zero','BI48','Refrigerator','Sub-Zero fridge','Refurbished',5200,3000,true)`);
  await query(`INSERT INTO products (sku, make, model, category, title, condition, price, cost, active) VALUES ('BIG-2','Wolf','R48','Range','Wolf range','Refurbished',5200,3000,true)`);
  await withDistance(68000, async () => {
    const res = await call({ skus: ['BIG-1'], deliveryMethod: 'delivery', address: '1 Free Way', city: 'Town', postal: 'L1V 1A1' });
    equal(res.status, 200);
    const o = await order((await res.json()).orderNumber);
    // Free to the customer, shown as $95 with $95 off the appliance: the total is the appliance plus HST.
    equal(feeOf(o), 94.99, 'delivery shows');
    equal(Number(o.subtotal), 5105);
    equal(Number(o.total), 5875.99);
    const lines = (await query('SELECT ii.description, ii.amount FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id WHERE i.order_id = $1 ORDER BY ii.id', [o.id])).rows;
    assert(lines.some((l) => /^Delivery — included/.test(l.description) && Number(l.amount) === 94.99), 'on the invoice');
  });
  await withDistance(180000, async () => {
    const res = await call({ skus: ['BIG-2'], deliveryMethod: 'delivery', address: '2 Far Way', city: 'Faraway', postal: 'L1V 1A1' });
    equal(feeOf(await order((await res.json()).orderNumber)), 284.99, 'past 150 km is still charged');
  });
});
