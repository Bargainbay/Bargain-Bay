// Marketing emails are designed (photos, prices, buttons) and carry Gmail's Promotions markup.
import { suite, test, assert, equal } from './_harness.mjs';
import { emailImage, pickEmailDeals, renderCampaignBody, promoAnnotations, packageDeals } from '../lib/campaign-design.js';
import { emailHtml } from '../lib/campaigns.js';

const u = (i, extra = {}) => ({ id: `U${i}`, make: 'LG', model: `M${i}`, category: ['Range', 'Refrigerator', 'Washer'][i % 3], price: 900 + i, compareAt: 1500, image: `/model-photos/M${i}.jpg`, condition: 'New Open Box', ...extra });
const ld = (head) => JSON.parse(head.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''));

suite('campaign email design');

test('only photos that show in an inbox, as absolute addresses', () => {
  assert(/^https?:\/\/.+\/model-photos\/X\.jpg$/.test(emailImage('/model-photos/X.jpg')));
  assert(emailImage('https://assets.ajmadison.com/image/upload/x/v1/a.jpg'));
  equal(emailImage('/stock/range.svg'), null);
  equal(emailImage('https://www.whirlpool.com/is/image/x.tif'), null);
  equal(pickEmailDeals([u(1, { image: '/stock/range.svg' })]).length, 0);
});

test('staff text and product names cannot inject markup', () => {
  const body = renderCampaignBody({ headline: '<b>x</b>', intro: '<script>1</script>\nline', deals: pickEmailDeals([u(1)]) });
  assert(!body.includes('<script>') && !body.includes('<b>x</b>') && body.includes('<br/>line'));
  const head = promoAnnotations({ deals: pickEmailDeals([u(1, { make: '</script>' }), u(2)]), topPct: 40, url: 'https://x.test' });
  equal((head.match(/<\/script>/g) || []).length, 1);
});

test('Gmail markup: a short real discount, and cards priced as retail less the saving', () => {
  const deals = pickEmailDeals([u(1), u(2), u(3)]);
  const items = ld(promoAnnotations({ deals, topPct: 40, url: 'https://x.test', endsAt: '2026-12-01T04:59:59+00:00' }));
  equal(items[0]['@type'], 'DiscountOffer');
  assert(items[0].description.length <= 45 && items[0].description === 'Save up to 40%');
  const cards = items.slice(1);
  equal(cards.length, 3);
  for (const c of cards) {
    const d = deals.find((x) => x.url === c.url);
    equal(c.price, d.was); equal(Number((c.price - c.discountValue).toFixed(2)), d.price);
  }
  equal(new Set(cards.map((c) => c.position)).size, 3);
});

test('the sent document puts the markup in the head, keeps the unsubscribe link and escapes names', () => {
  const html = emailHtml('', { name: '<img> Smith', email: 'a@b.ca', consentBasis: 'express' }, 'Hi {{name}}', '<script type="application/ld+json">[]</script>');
  assert(html.indexOf('ld+json') < html.indexOf('</head>'));
  assert(html.includes('/unsubscribe?') && html.includes('Hi &lt;img&gt;'));
});

test('a packages email lists cheapest first, with every photo, and marks final sale', () => {
  const b = (id, price, units) => ({ id, title: `Set ${id} (2 piece)`, price, regular: price + 100, save: 100, retail: price + 900, retailSave: 900, units });
  const list = packageDeals([b(1, 2000, [u(1, { compareAt: 1000 }), u(2, { compareAt: 1000 })]), b(2, 900, [u(3), u(4)])]);
  equal(list.map((x) => x.id).join(), '2,1');
  equal(list[0].name, 'Set 2');
  assert(list[0].finalSale && !list[1].finalSale);
  const body = renderCampaignBody({ headline: 'Packages', packages: list });
  equal((body.match(/GET THIS PACKAGE/g) || []).length, 2);
  assert(body.includes('/model-photos/M4.jpg') && body.includes('Final sale'));
  assert(list[0].was === 1800 && list[0].save === 900 && body.includes('Retail <s>'));
});
