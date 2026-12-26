// The holiday slideshow follows the calendar, the 12 Days giveaway is one of its slides, and every banner has artwork.
import { existsSync } from 'node:fs';
import { suite, test, equal, assert } from './_harness.mjs';
import { holidaySlides } from '../lib/holiday-slides.js';
import { DEALS, heroFor } from '../lib/deals-config.js';

const ids = (day) => holidaySlides(day)?.map((s) => s.id).join() ?? null;

suite('holiday slideshow');
test('nothing outside the season', () => {
  equal(ids('2026-12-16'), null);
  equal(ids('2027-01-04'), null);
});
test('the running stage leads, 12 Days is second while it runs, ended stages drop off', () => {
  equal(ids('2026-12-20'), 'pre,twelve,boxingday,boxingweek');
  equal(ids('2026-12-21'), 'boxingweek,twelve,boxingday');
  equal(ids('2026-12-25'), 'boxingweek,boxingday');
  equal(ids('2026-12-26'), 'boxingday,boxingweek');
  equal(ids('2027-01-03'), 'boxingweek');
});
test('every banner has its wide and phone artwork', () => {
  for (const s of holidaySlides('2026-12-17')) {
    if (s.id === 'twelve') continue;
    for (const shape of ['wide', 'phone']) assert(existsSync(new URL(`../public/banners/${s.id}-${shape}.jpg`, import.meta.url)), `${s.id}-${shape}`);
  }
});

// THE CHECK THAT WAS MISSING ON DEC 17: the 12 Days hero took the home page, so Pre-Boxing Week started with nothing on
// it. From today on, every dated campaign with a banner must reach the homepage on every day it runs.
suite('no dated campaign is hidden from the homepage');
test('each running deal with a hero is the hero or one of the slides', () => {
  const last = DEALS.filter((d) => d.hero).map((d) => d.to).sort().pop();
  const hidden = [];
  for (let t = Date.parse('2026-12-20T12:00:00Z'); ; t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (day > last) break;
    const running = DEALS.filter((d) => d.hero && day >= d.from && day <= d.to);
    const slides = holidaySlides(day);
    const hero = slides ? null : heroFor({ giveaway: false, active: running });
    for (const d of running) {
      const shown = slides ? slides.some((s) => s.deal === d.id) : hero?.kicker === d.title;
      if (!shown) hidden.push(`${day} ${d.id}`);
    }
  }
  equal(hidden.join(', '), '', 'give the campaign a slide, or move the one that is covering it');
});
