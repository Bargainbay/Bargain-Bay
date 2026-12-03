// Turns what staff typed on /admin/campaigns into a designed marketing email: their subject as the banner,
// their words under it, and photos and prices of what is on sale right now. Every email campaign goes out
// this way (owner, 2026-11-29); there is no plain-text campaign.
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { inSale, isBfDeal, topOffPct } from './bf-hero';
import { pickEmailDeals, renderCampaignBody, promoAnnotations, pctOffRetail, packageDeals } from './campaign-design';
import { liveBundles } from './bundles';
import { arrivalUnits, cheapestOfEachKind } from './arrivals';
import { money } from './constants';
import { SITE_URL } from './site';

const COUNT = 7;

/** { html, head } for a campaign, or null when there is no appliance with a photo to show. */
export async function composeCampaignEmail({ subject, message }) {
  const everything = await decorate(await getAvailable(), null);                // the shop's prices
  // A packages email (the subject says so) shows every package still fully for sale, cheapest first.
  if (/package/i.test(subject)) {
    const packages = packageDeals(await liveBundles(everything));
    if (!packages.length) return null;                                          // nothing to advertise: send nothing
    const url = `${SITE_URL}/bundles`;
    const topPct = Math.max(...packages.map((p) => p.pct));
    return {
      html: renderCampaignBody({
        theme: 'brand', kicker: 'Bargain Bay · Pickering', headline: subject,
        subhead: `${packages.length} packages from ${money(packages[0].price)}`, intro: message, packages,
        cta: { url, label: 'SEE ALL PACKAGES' },
        preheader: `${packages[0].name} ${money(packages[0].price)}. Photos and prices inside.`
      }),
      head: promoAnnotations({ deals: packages, topPct, url })
    };
  }
  // A new-arrivals email shows the new lot (which the ordinary picker leaves out) and links to its page.
  const arrivals = /new arrivals|just arrived/i.test(`${subject} ${message}`) ? arrivalUnits(everything) : [];
  if (arrivals.length) {
    // Cheapest first: one of each kind, the lowest price at the top.
    const kinds = cheapestOfEachKind(arrivals);
    const deals = pickEmailDeals(kinds, { count: kinds.length, allow: () => true }).sort((a, b) => a.price - b.price).slice(0, 9);
    if (deals.length) {
      // The smallest saving in the lot, so the claim is true of every unit.
      const pct = Math.min(...arrivals.map(pctOffRetail));
      const url = `${SITE_URL}/new-arrivals`;
      return {
        html: renderCampaignBody({
          theme: 'arrivals', kicker: 'Bargain Bay · Pickering', headline: subject,
          subhead: pct > 0 ? `New Scratch & Dent · ${pct}%+ off retail` : 'New Scratch & Dent', intro: message, deals,
          cta: { url, label: 'SHOP NEW ARRIVALS' },
          preheader: `${deals[0].name} ${money(deals[0].price)}. Photos and prices inside.`
        }),
        head: promoAnnotations({ deals, topPct: pct, url })
      };
    }
  }
  const units = everything.filter(inSale);                                      // our own stock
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
