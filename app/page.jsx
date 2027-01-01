import SmsSubscribe from '../components/SmsSubscribe';
import GoogleReviews from '../components/GoogleReviews';
import { getAvailable } from '../lib/inventory';
import { newestModels } from '../lib/group-units';
import { getSession } from '../lib/auth';
import { decorate } from '../lib/pricing';
import { COLLECTIONS, collectionFilter, money, REFURBISHED_WARRANTY_MONTHS, WARRANTY_SUMMARY } from '../lib/constants';
import ProductCard from '../components/ProductCard';
import HeroVideo from '../components/HeroVideo';
import Hero3D from '../components/Hero3D';
import PoppyArt from '../components/PoppyArt';
import TwelveArt from '../components/TwelveArt';
import GiveawayReel from '../components/GiveawayReel';
import BlackFridayHero from '../components/BlackFridayHero';
import ArrivalsHero from '../components/ArrivalsHero';
import HolidaySlides from '../components/HolidaySlides';
import { holidaySlides, animateSlides } from '../lib/holiday-slides';
import { columnFreezerSlide } from '../lib/column-freezers';
import ColumnFreezerHero from '../components/ColumnFreezerHero';
import { arrivalSlides, giveawaySlide } from '../lib/arrivals';
import { dealsSnapshot } from '../lib/deals';
import { heroFor, dayLabel, DEALS, isRunning } from '../lib/deals-config';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Bargain Bay — Discount Appliances Pickering & Scarborough | Tested & Working',
  description:
    `Name-brand appliances. Liquidation prices. Every unit tested & working with a ${WARRANTY_SUMMARY} — pickup, delivery & freight serving Pickering, Scarborough and the GTA.`,
  alternates: { canonical: '/' }
};

// Fallback per-category line-art if no real product photo is available.
const TILE_FALLBACK = {
  'refrigerators': '/stock/refrigerator.svg',
  'washers-dryers': '/stock/washer.svg',
  'dishwashers': '/stock/dishwasher.svg',
  'ranges-ovens': '/stock/range.svg',
  'microwaves-hoods': '/stock/microwave.svg',
  'under-500': '/stock/appliance.svg'
};

// Pick a real representative product photo for each category tile: the
// priciest available unit in the collection that has actual photography
// (image not a placeholder .svg). Falls back to the category line-art.
function tileImage(slug, units) {
  const match = units
    .filter(collectionFilter(slug))
    .filter((u) => u.image && !u.image.endsWith('.svg'))
    .sort((a, b) => (b.price || 0) - (a.price || 0))[0];
  return match ? match.image : TILE_FALLBACK[slug];
}

export default async function Home() {
  const session = await getSession();
  const units = await decorate(await getAvailable({ marketplace: true }), session);
  // Whatever is being promoted today. Any failure means the ordinary hero.
  const promo = heroFor(await dealsSnapshot().catch(() => null));
  // Null (nothing from the new lot on the site) falls through to the plain promo hero.
  const arrivals = promo?.scene === 'arrivals'
    ? arrivalSlides(units, 'Free delivery over $1,500, within 50 km \u00b7 Dec 2\u20138') : null;
  // While the 12 Days giveaway runs it leads the slideshow.
  if (arrivals && isRunning(DEALS.find((d) => d.id === 'twelve-days'))) {
    arrivals.unshift(giveawaySlide());
  }
  // Dec 17 to Jan 3: the Boxing banners take turns, with the 12 Days giveaway as one of them.
  const holiday = animateSlides(holidaySlides(), units);
  // The column freezer offer leads whatever else is on: first slide in season, the hero itself otherwise.
  const freezers = columnFreezerSlide(units);
  // The animated Boxing Week board carries the column freezers itself.
  if (freezers && holiday && !holiday.some((x) => x.board === 'bwmain')) holiday.unshift(freezers);
  // One card per model — four of the same fridge are one listing, not four tiles.
  const newest = newestModels(units, 12);
  const clearance = units.filter((u) => u.onClearance);
  const refurb = units.filter((u) => u.condition === 'Refurbished');
  const tileImages = Object.fromEntries(COLLECTIONS.map((c) => [c.slug, tileImage(c.slug, units)]));
  const topClearanceOff = clearance.reduce(
    (m, u) => Math.max(m, u.compareAt > u.price ? Math.round((1 - u.price / u.compareAt) * 100) : 0), 0
  );

  return (
    <div>
      {promo && promo.scene === 'blackfriday' ? (
        <BlackFridayHero promo={promo} units={units} />
      ) : holiday ? (
        <HolidaySlides slides={holiday} endsLabel={holiday.some((x) => x.ends) ? dayLabel(holiday.find((x) => x.ends).ends) : ''} />
      ) : freezers ? (
        <section className="hol"><div className="hol-view"><ColumnFreezerHero slide={freezers} /></div></section>
      ) : arrivals ? (
        <ArrivalsHero slides={arrivals} cta={promo.cta} />
      ) : promo ? (
        <section className={'hero hero-promo' + (promo.video ? ' hero-has-video' : '') + (promo.scene ? ` hero-scene-${promo.scene}` : '')} style={promo.bg ? { '--hero-bg': `url(${promo.bg})` } : undefined}>
          {promo.video && <HeroVideo src={promo.video} />}
          <div className="hero-inner">
            <span className="hero-kicker">{promo.kicker}</span>
            <h2 className="hero-title">{promo.headline}</h2>
            <p>{promo.sub}</p>
            {promo.code && (
              <p className="hero-code">
                Code <code>{promo.code.code}</code> · {promo.code.text}
              </p>
            )}
            <div className="btn-row">
              <a href={promo.cta.href} className="btn accent">{promo.cta.label}</a>
              <a href={promo.secondary.href} className="btn">{promo.secondary.label}</a>
            </div>
            {promo.showEnds !== false && <span className="hero-ends">Ends {dayLabel(promo.ends)}</span>}
          </div>
          {promo.scene === 'remembrance' && <PoppyArt />}
          {promo.scene === 'xmas' && <div className="hero-stage"><TwelveArt /><GiveawayReel /></div>}
          {promo.scene && promo.image && (
            <Hero3D scene={promo.scene} image={promo.image} alt={promo.imageAlt} badge={promo.badge} />
          )}
          {!promo.scene && promo.image && (
            <div className="hero-art">
              <img src={promo.image} alt={promo.imageAlt} />
              {promo.badge && (
                <span className="hero-badge"><small>{promo.badge.top}</small><b>{promo.badge.main}</b></span>
              )}
            </div>
          )}
        </section>
      ) : (
        <section className="hero">
          <div className="hero-inner">
            <h2 className="hero-title">Name-brand appliances. <em>Liquidation prices.</em></h2>
            <p>
              Overstock, open-box, and lightly-used fridges, washers, ranges and more — every unit
              tested, working, and backed by a {WARRANTY_SUMMARY}. Pickup or delivery across Pickering,
              Durham Region, Scarborough and the GTA.
            </p>
            <div className="btn-row">
              <a href="/shop" className="btn accent">Shop all appliances</a>
              <a href="/category/under-500" className="btn">Deals under $500</a>
            </div>
          </div>
        </section>
      )}

      {/* The page's one main heading: what we sell and where, whatever the hero is promoting. */}
      <h1 className="home-h1">Discount appliances in Pickering &amp; Scarborough</h1>

      {/* Products come straight after the hero: on a phone they used to start four screens down. */}
      <div className="section-head">
        <h2>New arrivals</h2>
        <a href="/shop">View all →</a>
      </div>
      <div className="grid">
        {newest.map((g) => <ProductCard key={g.rep.id} unit={g.rep} count={g.count} />)}
      </div>

      <GoogleReviews />

      {clearance.length > 0 && (
        <a href="/clearance" className="clearance-banner" aria-label="Shop clearance">
          <div className="clearance-banner-txt">
            <span className="clearance-kicker">Clearance · while they last</span>
            <strong>
              {clearance.length} unit{clearance.length === 1 ? '' : 's'} marked down
              {topClearanceOff > 0 ? ` — up to ${topClearanceOff}% off retail` : ''}
            </strong>
            <span className="clearance-banner-sub">Heavy markdowns on tested units · one-year warranty, {REFURBISHED_WARRANTY_MONTHS} months on refurbished</span>
          </div>
          <span className="clearance-banner-cta">Shop clearance →</span>
        </a>
      )}

      <SmsSubscribe where="home page" />

      {refurb.length > 0 && (
        <a href="/refurbished" className="clearance-banner refurb-banner" aria-label="Shop refurbished">
          <div className="clearance-banner-txt">
            <span className="clearance-kicker">Refurbished</span>
            <strong>{refurb.length} refurbished unit{refurb.length === 1 ? '' : 's'}, inspected and repaired</strong>
            <span className="clearance-banner-sub">Bench-tested back to full working order · {REFURBISHED_WARRANTY_MONTHS}-month warranty</span>
          </div>
          <span className="clearance-banner-cta">Shop refurbished →</span>
        </a>
      )}

      <div className="trust-strip">
        <div className="item"><span className="ico">✓</span><div><b>Tested &amp; working</b><span>Every unit is bench-tested before it&apos;s listed.</span></div></div>
        <div className="item"><span className="ico">①</span><div><b>Warranty included</b><span>One year, or {REFURBISHED_WARRANTY_MONTHS} months on refurbished units.</span></div></div>
        <div className="item"><span className="ico">⇄</span><div><b>Pickup, delivery &amp; freight</b><span>Free warehouse pickup, flat-fee local delivery, freight for the big stuff — Durham Region / GTA.</span></div></div>
      </div>

      <div className="section-head">
        <h2>Shop by category</h2>
        <a href="/shop">View all →</a>
      </div>
      <div className="tile-grid">
        {COLLECTIONS.map((c) => {
          const count = units.filter(collectionFilter(c.slug)).length;
          if (!count) return null; // no tile for an empty category
          return (
            <a key={c.slug} href={`/category/${c.slug}`} className="cat-tile">
              <span className="cat-thumb"><img src={tileImages[c.slug]} alt="" aria-hidden="true" loading="lazy" /></span>
              <span className="cat-label">{c.label}</span>
              <span className="count">{count} available</span>
            </a>
          );
        })}
      </div>

      <div className="panel" style={{ marginTop: 32 }}>
        <h2 style={{ fontSize: 17 }}>Why Bargain Bay</h2>
        <p style={{ fontSize: 14.5, margin: '8px 0' }}>
          We&apos;re the liquidation arm of RS Solutions. We buy overstock, open-box, and lightly-used
          appliances from major retailers and distributors, put every one through a working test, and
          pass the savings straight to you. Same brands you&apos;d pay full price for — Frigidaire, LG,
          Samsung, Bosch, KitchenAid, Whirlpool, Bertazzoni and more — for a fraction of retail,
          serving Pickering, Scarborough and the GTA.
        </p>
        <p style={{ fontSize: 14.5, margin: '8px 0' }}>
          <b>How it works:</b> Browse — every listing shows the make, model, condition, and price. Buy — secure checkout online, or reserve and
          pay on pickup. Get it home — free pickup from our Pickering warehouse, flat-fee local
          delivery, or a freight quote for oversized and out-of-area orders.
        </p>
        <p style={{ fontSize: 14.5, margin: '8px 0 0' }}>
          Every appliance comes with a <b>warranty</b>: one year, or {REFURBISHED_WARRANTY_MONTHS} months on refurbished
          units. If a covered unit stops working in that time, we&apos;ll repair or replace it. Liquidation pricing, full peace of mind.
        </p>
      </div>
    </div>
  );
}
