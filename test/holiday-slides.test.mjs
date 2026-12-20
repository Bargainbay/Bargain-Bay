// The holiday slideshow follows the calendar, and the 12 Days giveaway is one of its slides, never the whole hero.
import { suite, test, equal, assert } from './_harness.mjs';
import { holidaySlides } from '../lib/holiday-slides.js';
import { DEALS, heroFor } from '../lib/deals-config.js';

const u = (id, category, price) => ({ id, category, price, image: `/x/${id}.jpg`, title: category });
const units = [u('r', 'Refrigerator', 600), u('g', 'Range', 500), u('d', 'Dryer', 400), u('p', 'Pedestal', 90)];
const themes = (day) => holidaySlides(units, day)?.map((s) => s.theme).join() ?? null;

suite('holiday slideshow');
test('nothing outside the season', () => {
  equal(themes('2026-12-16'), null);
  equal(themes('2027-01-04'), null);
});
test('the running stage leads, 12 Days is second while it runs, ended stages drop off', () => {
  equal(themes('2026-12-20'), 'preboxing,twelve,blowout,bweek');
  equal(themes('2026-12-24'), 'preboxing,twelve,blowout,bweek');
  equal(themes('2026-12-25'), 'preboxing,blowout,bweek');
  equal(themes('2026-12-26'), 'blowout,bweek');
  equal(themes('2026-12-28'), 'bweek');
  equal(themes('2027-01-03'), 'bweek');
});
test('the blowout shows a pedestal and a dryer, and nothing claims scarcity', () => {
  const s = holidaySlides(units, '2026-12-20');
  equal(s.find((x) => x.theme === 'blowout').images.slice(0, 2).join(), '/x/p.jpg,/x/d.jpg');
  assert(!/one of a kind|gone|hurry/i.test(JSON.stringify(s)));
});

// THE CHECK THAT WAS MISSING ON DEC 17: the 12 Days hero took the home page, so Pre-Boxing Week started with nothing on
// it. From today on, every dated campaign with a banner must reach the homepage on every day it runs.
suite('no dated campaign is hidden from the homepage');
test('each running deal with a hero is the hero or one of the slides', () => {
  const themeFor = { 'twelve-days': 'twelve', 'pre-boxing': 'preboxing', 'boxing-day': 'blowout', 'boxing-week': 'bweek' };
  const last = DEALS.filter((d) => d.hero).map((d) => d.to).sort().pop();
  const hidden = [];
  for (let t = Date.parse('2026-12-20T12:00:00Z'); ; t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (day > last) break;
    const running = DEALS.filter((d) => d.hero && day >= d.from && day <= d.to);
    const slides = holidaySlides(units, day);
    const hero = slides ? null : heroFor({ giveaway: false, active: running });
    for (const d of running) {
      const shown = slides ? slides.some((s) => s.theme === themeFor[d.id]) : hero?.kicker === d.title;
      if (!shown) hidden.push(`${day} ${d.id}`);
    }
  }
  equal(hidden.join(', '), '', 'give the campaign a slide, or move the one that is covering it');
});
