// Turns what staff typed on /admin/campaigns into a designed marketing email: their subject as the banner,
// their words under it, and photos and prices of what is on sale right now. Every email campaign goes out
// this way (owner, 2026-11-29); there is no plain-text campaign.
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { inSale, isBfDeal, topOffPct } from './bf-hero';
import { pickEmailDeals, renderCampaignBody, promoAnnotations } from './campaign-design';
import { money } from './constants';
import { SITE_URL } from './site';

const COUNT = 7;

/** { html, head } for a campaign, or null when there is no appliance with a photo to show. */
export async function composeCampaignEmail({ subject, message }) {
  const units = (await decorate(await getAvailable(), null)).filter(inSale);   // the shop's prices, our own stock
  // A Black Friday email shows only the Black Friday deals and links to their page.
  const blackFriday = /black friday|cyber monday/i.test(`${subject} ${message}`) && units.some(isBfDeal);
  const pool = blackFriday ? units.filter(isBfDeal) : units;
  const deals = pickEmailDeals(pool, { count: COUNT });
  if (!deals.length) return null;
  const pct = topOffPct(pool);
  const url = `${SITE_URL}/${blackFriday ? 'black-friday' : 'shop'}`;
  return {
    html: renderCampaignBody({
      theme: blackFriday ? 'bf' : 'brand',
      kicker: 'Bargain Bay · Pickering',
      headline: subject,
      subhead: pct ? `Up to ${pct}% off retail` : '',
      intro: message,
      deals,
      cta: { url, label: blackFriday ? 'SHOP THE DEALS' : 'SHOP ALL APPLIANCES' },
      preheader: `${deals[0].name} ${money(deals[0].price)}. Photos and prices inside.`
    }),
    head: promoAnnotations({ deals, topPct: pct, url })
  };
}
