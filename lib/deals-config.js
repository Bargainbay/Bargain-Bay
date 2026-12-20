// What we are promoting, and when. NO imports: the banner, the /deals page and
// the tests all read this, and none of them should drag a database in.
//
// WHAT LIVES HERE AND WHAT DELIBERATELY DOES NOT
// This file says which promotion is running and which units to put in front of
// people. It never says what a code is WORTH or what a unit COSTS:
//   · a code's value, minimum, end date and remaining uses are read from the
//     `coupons` table (lib/deals.js), so the page cannot describe a code
//     differently from the way checkout applies it; and
//   · every price shown comes from lib/pricing.js, as everywhere else.
// A deal that needs a code (`needsCode`) is simply not shown until that code is
// live in /admin/coupons. Advertising a code that checkout then refuses is the
// worst thing a promotion page can do.

// Dates are Toronto calendar days, inclusive. `from`/`to` are YYYY-MM-DD;
// `fromTime` ('HH:MM', Toronto) holds a deal back until a time on its first day
// — BOO31 is meant to be a surprise at 5pm, and a coupon's own start is only a
// date, so the secrecy has to live here.
// Dollars donated per order, Remembrance week. Say it once, here.
export const REMEMBRANCE_DONATION = 10;

export const DEALS = [
  {
    id: 'hosting',
    title: 'Thanksgiving Hosting Sale',
    blurb: 'Ranges, ovens, cooktops and dishwashers for the biggest cooking weekend of the year.',
    from: '2026-10-05', to: '2026-10-12',
    code: 'HOST75', needsCode: true,
    hero: { headline: 'Thanksgiving hosting, sorted.', sub: 'Ranges, double ovens, cooktops and dishwashers, tested and under retail.' },
    skus: ['RS-0608-069', 'S-ORD115896-025', 'S-ORD115896-026', '7405738040-053', 'S-ORD115896-003', 'S-ORD115896-004', 'S-ORD115896-010']
  },
  {
    id: 'laundry',
    title: 'Laundry Week',
    blurb: 'Dryers, washers and pedestals. Build a pair, or add storage under the one you have.',
    from: '2026-10-13', to: '2026-10-19',
    code: 'LAUNDRY100', needsCode: true,
    hero: { headline: 'Laundry Week.', sub: 'Dryers from $346, washers, matching pairs and pedestals.' },
    skus: ['SS-114238-027', 'RS-0608-046', 'RS-0608-047', 'RS-0608-048', 'RS-0608-026', 'RS-0608-029', 'S-ORD115896-017', 'S-ORD115896-031', 'PS-INV117278-003', 'PS-INV117226-001', '7405738040-057']
  },
  {
    id: 'diwali',
    title: 'Diwali Season Sale',
    blurb: 'A new appliance for the new season. Fridges, ranges and dishwashers, delivered across Durham and the GTA.',
    from: '2026-10-19', to: '2026-11-08',
    code: 'DIWALI150', needsCode: true,
    hero: {
      headline: 'A new appliance for the new season.', sub: 'Fridges, ranges and dishwashers, delivered across Durham and the GTA.',
      // 3D stage (components/Hero3D.jsx). The photo is the REAL Frigidaire FRSS2623AS (SS-114238-013), background cut out.
      scene: 'diwali', image: '/deals/diwali-fridge.png', imageAlt: 'Frigidaire stainless steel side-by-side refrigerator',
      badge: { top: 'Take', main: '$150', bottom: 'off' }
    },
    skus: [
      'SS-114238-011', 'SS-114239-011', '7405738040-046', 'RS-0608-091', 'SS-114238-013',
      // Added 2026-11-04 with a 5% "Diwali price" (a clearance markdown on each unit, note
      // "Diwali price: 5% off, through Nov 8"). The markdowns are NOT removed by the deal ending:
      // remove them in /admin/clearance after Nov 8 or they stay on /clearance.
      'SS-PS-INV117385-006', 'S-ORD115896-003', 'S-ORD115896-004', 'S-ORD115896-005', 'S-ORD115896-006',
      'SS-FloorCount-Oct28-005', 'SS-12345678-013', 'SS-12345678-018', 'SS-11236-003', 'SS-Storage-Lot-010',
      'S-ORD115896-013', 'S-ORD115896-014', 'S-ORD115896-024', 'SS-117082-031', 'S-ORD115896-020',
      'PS-INV117519-001', 'PS-INV117519-002', 'SS-117082-022', 'S-ORD115896-025', 'S-ORD115896-026'
    ]
  },
  {
    id: 'trade',
    title: 'Trade & Contractor Week',
    blurb: 'Landlord, flipper or contractor? Reseller pricing on every unit, and several identical units to outfit a building in one trip.',
    from: '2026-10-21', to: '2026-10-25',
    code: null, needsCode: false,
    cta: { label: 'Apply for reseller pricing', href: '/account' },
    hero: { headline: 'Landlord, flipper or contractor?', sub: 'Reseller pricing on every unit, and identical units to outfit a building in one trip.', cta: { label: 'Apply for reseller pricing', href: '/account' } },
    skus: ['SS-117082-015', 'SS-117082-016', 'SS-117082-017', 'PS-INV117299-004', 'PS-INV117299-005', 'PS-INV117299-006', 'RS-0608-046', 'RS-0608-047', 'RS-0608-048']
  },
  {
    id: 'halloween',
    title: '31-Hour Halloween Flash',
    blurb: 'Scary prices, nothing scary inside. Ends at midnight Saturday.',
    from: '2026-10-30', fromTime: '17:00', to: '2026-10-31',
    teaseFrom: '2026-10-29', // not listed under "Coming up" before this day
    code: 'BOO31', needsCode: true,
    // beatsGiveaway: for these 31 hours the flash takes the homepage hero from the
    // giveaway (the giveaway stays one click away: it is the second button, and
    // it keeps its link in the header bar). It shares the giveaway's Halloween
    // backdrop so the two read as one campaign.
    hero: {
      headline: '31 hours. $31 off.',
      sub: 'Scary-good prices. Ends at midnight Saturday. Nothing scary inside.',
      bg: '/giveaway/halloween-hero-bg.jpg',
      beatsGiveaway: true
    },
    skus: []
  },
  // ---- Remembrance week (owner, 2026-11-04) -------------------------------
  // NOT a sale. The banner says what we are donating and nothing else; on the
  // day itself it is a line of text with no link and no shop prompt. `banner`
  // overrides the generic "<title>: <coupon>" line; `label: null` = no link.
  // REMEMBRANCE_DONATION is the per-order figure (orders placed Nov 5-11).
  {
    id: 'remembrance',
    title: 'Remembrance Week',
    blurb: `For every order through November 11 we are donating $${REMEMBRANCE_DONATION} to the Royal Canadian Legion Poppy Campaign.`,
    from: '2026-11-09', to: '2026-11-10',
    code: null, needsCode: false,
    banner: {
      text: `Remembrance week: we are donating $${REMEMBRANCE_DONATION} from every order to the Royal Canadian Legion Poppy Campaign. Veterans, military and first responders: ask us about your standing discount.`,
      href: '/contact', label: 'Get in touch \u2192'
    },
    hero: {
      scene: 'remembrance', showEnds: false,
      headline: 'Remembrance Week.',
      sub: `For every order through November 11 we are donating $${REMEMBRANCE_DONATION} to the Royal Canadian Legion Poppy Campaign. Veterans, military and first responders: ask us about your standing discount.`,
      cta: { label: 'Ask about your discount', href: '/contact' }
    },
    skus: []
  },
  {
    id: 'remembrance-day',
    title: 'Remembrance Day',
    blurb: 'Lest we forget.',
    from: '2026-11-11', to: '2026-11-11',
    code: null, needsCode: false,
    banner: { text: 'Lest we forget.', href: null, label: null },
    hero: {
      scene: 'remembrance', showEnds: false,
      headline: 'Lest we forget.',
      sub: 'We remember those who served and those who serve today. Thank you.',
      cta: { label: 'Shop all appliances', href: '/shop' }
    },
    skus: []
  },
  // ---- Black Friday (Fri Nov 27, Cyber Monday Nov 30) ---------------------
  {
    id: 'bf-tease',
    title: 'Black Friday is coming',
    blurb: 'Black Friday doorbusters from Monday November 23.',
    from: '2026-11-12', to: '2026-11-16', // ended early (2026-11-17, owner): Black Friday Week starts now, and a bar saying "starts November 23" would contradict the hero
    code: null, needsCode: false,
    banner: { text: 'Black Friday is November 27. Doorbusters start November 23.', href: '/deals', label: 'Get ready \u2192' },
    skus: []
  },
  {
    id: 'blackfriday',
    // 2026-11-30, the last day (owner): the banners read Cyber Monday. The id, scene, page and coupon keep their names.
    title: 'Cyber Monday',
    blurb: 'Name-brand appliance doorbusters. Last day today.',
    // PULLED FORWARD from 2026-11-23 to 2026-11-17 (owner). `needsCode` is OFF so the hero shows without a coupon: the hero
    // then advertises NO code. The moment BLACKFRIDAY exists in /admin/coupons it is read from there and appears on the hero
    // by itself (value, minimum and end date come from the coupon, never from this file).
    from: '2026-11-17', to: '2026-11-30',
    code: 'BLACKFRIDAY', needsCode: false,
    banner: { text: 'Cyber Monday is on. Doorbusters end tonight.', href: '/black-friday', label: 'Shop the deals \u2192' },
    hero: {
      headline: 'Cyber Monday.', sub: 'Name-brand appliance doorbusters, ending tonight.',
      cta: { label: 'Shop Cyber Monday deals', href: '/black-friday' },
      // The homepage draws components/BlackFridayHero.jsx for this scene: a slide per doorbuster, from live stock.
      scene: 'blackfriday'
    },
    skus: []
  },
  // ---- New arrivals week: lot S-ORD116275 (owner, 2026-11-30) --------------
  {
    id: 'new-arrivals',
    title: 'New arrivals',
    blurb: 'New scratch & dent appliances just in, with free delivery on orders over $1,500 within 50 km of Pickering.',
    // The free delivery itself is enforced by PROMO_FREE_DELIVERY in lib/delivery-zones.js: keep the dates the same.
    from: '2026-12-02', to: '2026-12-08',
    code: null, needsCode: false,
    banner: { text: 'New arrivals: free delivery over $1,500 within 50 km, Dec 2 to 8.', href: '/new-arrivals', label: 'Shop new arrivals \u2192',
      extra: { text: '12 Days of Giveaways: enter now', href: '/giveaway' } },
    hero: {
      headline: 'Brand new. For less.', sub: 'New scratch & dent appliances, just arrived.',
      cta: { label: 'Shop new arrivals', href: '/new-arrivals' },
      // The homepage draws components/ArrivalsHero.jsx for this scene: three banners from live stock.
      scene: 'arrivals'
    },
    skus: []
  },
  // ---- 12 Days of Giveaways (entries open Dec 4, draws Dec 13-24) ---------
  // Entry happens on Instagram and the rules are on /giveaway (app/giveaway/TwelveDays.jsx). This is NOT a GIVEAWAYS
  // entry: there is no site form. While new-arrivals is running it ends sooner, so it keeps the hero and this rides
  // along as the banner's second link; from Dec 9 this takes the hero.
  {
    id: 'twelve-days',
    title: '12 Days of Giveaways',
    blurb: 'A new prize every day from December 13 to 24, and an LG Styler on December 24. No purchase necessary.',
    from: '2026-12-04', to: '2026-12-24',
    code: null, needsCode: false,
    cta: { label: 'How to enter', href: '/giveaway' },
    banner: {
      text: '12 Days of Giveaways: a new prize every day, December 13 to 24. No purchase necessary.',
      href: '/giveaway', label: 'How to enter \u2192',
      extra: { text: 'Holiday season prices are on', href: '/clearance' }
    },
    hero: {
      scene: 'xmas',
      headline: 'A new prize every day.',
      sub: 'December 13 to 24, with an LG Styler on December 24. No purchase necessary.',
      cta: { label: 'How to enter', href: '/giveaway' },
      secondary: { label: 'Shop holiday season prices', href: '/clearance' }
    },
    skus: []
  },
  // ---- Holiday season stages (owner, 2026-12-14) --------------------------
  {
    id: 'pre-boxing',
    title: 'Pre-Boxing Week',
    blurb: 'Lower prices are on, with free delivery over $1,500 within 50 km.',
    from: '2026-12-17', to: '2026-12-20',
    code: null, needsCode: false, headerFirst: true,
    // Prices are the dated list in lib/stage-prices.js; the delivery offer is HOLIDAY_FREE_DELIVERY in lib/delivery-zones.js.
    banner: { text: 'Pre-Boxing Week: lower prices are on, with free delivery over $1,500 within 50 km.', href: '/shop', label: 'Shop now \u2192', extra: { text: '12 Days of Giveaways: enter now', href: '/giveaway' } },
    hero: { headline: 'Pre-Boxing Week.', sub: 'Lower prices are on, with free delivery over $1,500 within 50 km.', cta: { label: 'Shop all appliances', href: '/shop' } },
    skus: []
  },
  {
    id: 'boxing-day',
    title: 'Boxing Day Blowout',
    blurb: 'Our lowest prices on pedestals, dryers and more, with free delivery over $1,500 within 50 km.',
    from: '2026-12-26', to: '2026-12-27',
    code: null, needsCode: false, headerFirst: true,
    // Prices are the dated list in lib/stage-prices.js; the delivery offer is HOLIDAY_FREE_DELIVERY in lib/delivery-zones.js.
    banner: { text: 'Boxing Day Blowout: our lowest prices on pedestals, dryers and more, with free delivery over $1,500 within 50 km.', href: '/shop', label: 'Shop now \u2192' },
    hero: { headline: 'Boxing Day Blowout.', sub: 'Our lowest prices on pedestals, dryers and more, with free delivery over $1,500 within 50 km.', cta: { label: 'Shop all appliances', href: '/shop' } },
    skus: []
  },
  {
    id: 'boxing-week',
    title: 'Boxing Week Sale',
    blurb: 'Sales on fridges, dryers and stoves, with free delivery over $1,500 within 50 km.',
    from: '2026-12-21', to: '2027-01-03',
    code: null, needsCode: false, headerFirst: true,
    // Prices are the dated list in lib/stage-prices.js; the delivery offer is HOLIDAY_FREE_DELIVERY in lib/delivery-zones.js.
    banner: { text: 'Boxing Week Sale on now: sales on fridges, dryers and stoves, with free delivery over $1,500 within 50 km.', href: '/shop', label: 'Shop now \u2192' },
    hero: { headline: 'Boxing Week Sale.', sub: 'Sales on fridges, dryers and stoves, with free delivery over $1,500 within 50 km.', cta: { label: 'Shop all appliances', href: '/shop' } },
    skus: []
  }
];

// The Christmas look (app/christmas.css). Toronto days, inclusive; it switches itself off.
export const CHRISTMAS = { from: '2026-12-04', to: '2027-01-01' };

// One unit a week gets an extra markdown (set in /admin, floor-checked there).
// This only says which unit to feature; the price shown is whatever the
// resolver says today, so a drop that was never set up simply shows its normal
// price rather than a made-up one.
export const DROPS = [
  { from: '2026-10-05', to: '2026-10-12', sku: 'RS-0608-069' },
  { from: '2026-10-13', to: '2026-10-18', sku: 'RS-0608-046' },
  { from: '2026-10-19', to: '2026-10-25', sku: '7405738040-053' },
  { from: '2026-10-26', to: '2026-11-01', sku: 'SS-116480-031' }
];

// The giveaways. Everything the entry form, the rules and the admin draw need to
// agree on lives here. Entries are keyed by `id` in `giveaway_entries`, so a new
// giveaway never touches an old one's entries, winner or history.
//
// GIVEAWAY (below) is the one the public page, the entry API and the site banner
// run. The admin screen can open any of them.
export const GIVEAWAYS = {
  'thanksgiving-2026': {
    id: 'thanksgiving-2026',
    title: 'Thanksgiving Freezer Giveaway',
    prize: 'a Frigidaire 7 cu. ft. Garage Ready Convertible Upright Freezer (FFUE0726AW)',
    prizeShort: 'Frigidaire 7 cu. ft. upright freezer',
    retailValue: 449,
    from: '2026-10-05', to: '2026-10-12',
    drawDate: '2026-10-13'
  },
  'halloween-2026': {
    id: 'halloween-2026',
    title: 'Halloween Giveaway',
    prize: 'a SMEG countertop oven in black (model COFO1BLUS)',
    prizeShort: 'SMEG countertop oven',
    retailValue: 1299,
    from: '2026-10-20', to: '2026-10-31',
    drawDate: '2026-11-02',
    // The costume contest judges on this date. Entries stay open until `to`, and
    // the +5 is added before the draw.
    costumeJudgeDate: '2026-11-01',
    hero: {
      kicker: 'Giveaway \u00b7 no purchase necessary',
      headline: 'Win a SMEG countertop oven.',
      sub: 'Halloween is on us. One SMEG oven, worth $1,299, goes to one lucky winner. Show us your best costume for bonus entries.',
      cta: { label: 'Enter now', href: '/giveaway' },
      // The prize is the REAL product photo (background removed), never a
      // generated picture of the oven. Only the backdrop is generated.
      bg: '/giveaway/halloween-hero-bg.jpg',
      video: null,
      image: '/giveaway/smeg-oven.png',
      imageAlt: 'SMEG countertop oven in black, model COFO1BLUS',
      badge: { top: 'Worth', main: '$1,299' }
    }
  }
};

export const GIVEAWAY = GIVEAWAYS['halloween-2026'];

// Entering takes three things, all REQUIRED: a Bargain Bay account, agreement to
// receive our deals-and-flyers email, and the entry form. That earns ONE entry.
// Bonus entries are optional: following us on Instagram (+1), and the costume
// contest (+5 for the ONE costume we judge best). The total is derived every
// time it is needed (lib/giveaway) from facts that live elsewhere, never stored,
// so it cannot drift from the review it describes.
//
// `video` is the Thanksgiving giveaway's "what I'm thankful for" bonus. It is
// no longer offered, but entries that earned it keep it, so an old giveaway's
// numbers do not change.
export const BONUS = { instagram: 1, costume: 5, video: 3 };

export function ticketsOf(f) {
  return 1
    + (f.instagram_handle ? BONUS.instagram : 0)
    + (f.video_status === 'approved' ? BONUS.video : 0)
    + (f.costume_best ? BONUS.costume : 0);
}
export const MAX_TICKETS = 1 + BONUS.instagram + BONUS.costume;

// The words next to the REQUIRED subscription box. This sentence is what we keep
// as consent evidence, so it names who is sending, what, roughly how often, and
// how to stop. One definition, used by the form (what they see) and the server
// (what we record) so the two can never differ.
export const GIVEAWAY_EMAIL_TEXT =
  'Email me Bargain Bay\u2019s deals, flyers and new-arrival announcements (about once a week). ' +
  'From Bargain Bay, 1135 Squires Beach Rd, Pickering ON. You can unsubscribe at any time using the link in any of those emails, and your giveaway entry stays valid if you do.';

// ---- time -------------------------------------------------------------------

// Toronto's date and clock for an instant. The server runs on UTC; a promotion
// that ends "Monday" ends Monday in Toronto, not at 8pm Sunday.
export function torontoParts(now = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

export function isRunning(deal, now = new Date()) {
  const { date, time } = torontoParts(now);
  if (date < deal.from || date > deal.to) return false;
  if (deal.fromTime && date === deal.from && time < deal.fromTime) return false;
  return true;
}

// Announced but not started. Only the DAY counts: a held-back deal (fromTime)
// on its own start day, before the hour, is neither running nor listed as
// upcoming. It is meant to be a surprise, and a schedule would spoil it. A deal
// with `teaseFrom` stays out of the list until that day.
export function isUpcoming(deal, now = new Date()) {
  const { date } = torontoParts(now);
  if (deal.teaseFrom && date < deal.teaseFrom) return false;
  return date < deal.from;
}

export function christmasOn(now = new Date()) {
  return isRunning(CHRISTMAS, now);
}

export function dropFor(now = new Date()) {
  const { date } = torontoParts(now);
  return DROPS.find((d) => date >= d.from && date <= d.to) || null;
}

export function giveawayOpen(now = new Date(), g = GIVEAWAY) {
  const { date } = torontoParts(now);
  return date >= g.from && date <= g.to;
}

// "Mon Oct 12" for a YYYY-MM-DD, without letting the browser's zone shift it.
export function dayLabel(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-CA', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric'
  });
}

// "$75 off orders of $750 or more", from the coupon row itself, so the words on
// the page are the rule checkout applies.
export function describeCoupon(c) {
  const v = Number(c.value) || 0;
  const off = c.kind === 'percent' ? `${v}% off` : `$${v % 1 ? v.toFixed(2) : v} off`;
  const min = Number(c.minSubtotal) || 0;
  return min > 0 ? `${off} orders of $${min % 1 ? min.toFixed(2) : min} or more` : `${off} your order`;
}

// What the site-wide bar says. `snap` is the output of dealsSnapshot().
// Soonest-ending deal first: on a changeover day the one about to lapse is the
// one worth a click. A giveaway rides along as a second link, not a second bar.
export function bannerFor(snap) {
  if (!snap) return null;
  const d = snap.active.find((x) => x.headerFirst) || snap.active[0];
  const g = snap.giveaway;
  if (!d && !g) return null;
  if (d?.banner) {
    return {
      text: d.banner.text,
      href: d.banner.href,
      label: d.banner.label,
      extra: d.banner.extra || (d.id !== 'twelve-days' && snap.active.some((x) => x.id === 'twelve-days') ? { text: '12 Days of Giveaways: enter now', href: '/giveaway' } : null) || (g && d.banner.href ? { text: `Win a ${GIVEAWAY.prizeShort}`, href: '/giveaway' } : null)
    };
  }
  let text;
  if (d) {
    text = d.coupon
      ? `${d.title}: ${describeCoupon(d.coupon)} with code ${d.coupon.code}`
      : d.title;
  } else {
    text = `${GIVEAWAY.title}: win a ${GIVEAWAY.prizeShort}`;
  }
  return {
    text,
    href: d ? '/deals' : '/giveaway',
    extra: d && g ? { text: `Win a ${GIVEAWAY.prizeShort}`, href: '/giveaway' } : null
  };
}

// What the homepage's top banner says. A giveaway that is open wins (it has a
// deadline and an action); otherwise the soonest-ending deal, same rule as the
// header bar; otherwise null and the page shows its ordinary "name-brand
// appliances" hero. To feature something new there, give its entry in DEALS a
// `hero` and it appears for exactly the days it runs.
export function heroFor(snap) {
  if (!snap) return null;
  const sec = { label: 'See all deals', href: '/deals' };
  const art = (h) => ({ scene: h.scene || null, bg: h.bg || null, video: h.video || null, image: h.image || null, imageAlt: h.imageAlt || '', badge: h.badge || null });
  // A deal's hero. `giveawayLink`: while a giveaway is open and the deal has taken
  // the slot from it, the giveaway stays one click away as the second button.
  const dealHero = (d, giveawayLink) => ({
    kicker: d.title,
    headline: d.hero.headline,
    sub: d.hero.sub,
    code: d.coupon ? { code: d.coupon.code, text: describeCoupon(d.coupon) } : null,
    ends: d.coupon?.endsAt || d.to,
    showEnds: d.hero.showEnds !== false,
    cta: d.hero.cta || { label: 'Shop the deal', href: '/deals' },
    secondary: giveawayLink ? { label: 'Enter the giveaway', href: '/giveaway' } : d.hero.secondary || (d.hero.cta ? sec : { label: 'Shop all appliances', href: '/shop' }),
    ...art(d.hero)
  });
  // Normally an open giveaway has a deadline and an action, so it takes the hero.
  // A deal marked `beatsGiveaway` (the 31-hour flash) is the exception, and only
  // while it is RUNNING, which for a code-driven deal means its code is live.
  const flash = snap.active.find((x) => x.hero?.beatsGiveaway);
  if (flash) return dealHero(flash, !!snap.giveaway);
  if (snap.giveaway) {
    const g = GIVEAWAY.hero;
    return { kicker: g.kicker, headline: g.headline, sub: g.sub, code: null,
             ends: GIVEAWAY.to, cta: g.cta, secondary: sec, ...art(g) };
  }
  const d = snap.active.find((x) => x.hero);
  return d ? dealHero(d, false) : null;
}
