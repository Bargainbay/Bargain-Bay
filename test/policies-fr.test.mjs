import { suite, test, assert, equal } from './_harness.mjs';
import { readFileSync } from 'node:fs';

// The French policy pages are translations. If the English one gains or loses a
// section or a bullet, the French one has to follow.
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const count = (s, re) => (s.match(re) || []).length;

suite('French policy pages');

for (const name of ['privacy', 'returns']) {
  test(`French ${name} policy keeps the English page's shape`, () => {
    const en = read(`app/policies/${name}/page.jsx`);
    const fr = read(`app/policies/${name}/fr/page.jsx`);
    for (const re of [/<h2/g, /<li>/g, /<p[\s>]/g]) equal(count(fr, re), count(en, re), String(re));
    for (const c of ['FINAL_SALE_OVER_PCT', 'DOA_REPORT_HOURS', 'CHANGE_OF_MIND_DAYS', 'REFUND_FEE_PCT', 'CLARITY_ID', 'TIKTOK_PIXEL_ID']) {
      equal(fr.includes(`{${c}`), en.includes(`{${c}`), c);
    }
    assert(en.includes(`/policies/${name}/fr`));
    assert(fr.includes(`href="/policies/${name}"`));
  });
}
