import { suite, test } from './_harness.mjs';
import assert from 'node:assert/strict';
import { GUIDES, guideBySlug } from '../lib/guides.js';
import { LOCAL_AREAS } from '../lib/local-areas.js';
import { COLLECTIONS } from '../lib/constants.js';

suite('buying guides and town pages');
test('every guide is complete and has its own address', () => {
  assert.equal(new Set(GUIDES.map((g) => g.slug)).size, GUIDES.length);
  assert.equal(new Set(GUIDES.map((g) => g.title)).size, GUIDES.length);
  for (const g of GUIDES) {
    assert.match(g.slug, /^[a-z0-9-]+$/);
    assert.ok(g.title && g.summary && g.sections.length >= 3, g.slug);
    assert.ok(!g.collection || COLLECTIONS.some((c) => c.slug === g.collection), g.slug);
    if (g.date) assert.match(g.date, /^\d{4}-\d{2}-\d{2}$/);
    for (const s of g.sections) assert.ok(s.h && (s.p || s.list?.length), g.slug);
  }
});

test('each town page says its own thing and links real guides', () => {
  for (const key of ['intro', 'getting', 'homes']) {
    assert.equal(new Set(LOCAL_AREAS.map((a) => a[key])).size, LOCAL_AREAS.length, key);
  }
  const questions = LOCAL_AREAS.flatMap((a) => a.faqs.map((f) => f.q));
  assert.equal(new Set(questions).size, questions.length);
  for (const a of LOCAL_AREAS) for (const slug of a.guides) assert.ok(guideBySlug(slug), `${a.slug}: ${slug}`);
});
