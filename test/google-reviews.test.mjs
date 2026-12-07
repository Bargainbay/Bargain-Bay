// What we show of Google's reviews.
import { suite, test, equal } from './_harness.mjs';
import { shapeReviews } from '../lib/google-reviews.js';

suite('Google reviews');

test('keeps the words and the author, drops empty reviews and unsafe links', () => {
  const r = shapeReviews({ rating: 4.9, userRatingCount: 10, reviews: [
    { rating: 5, text: 'Great stove', relativePublishTimeDescription: 'a week ago', authorAttribution: { displayName: 'Sam', uri: 'javascript:alert(1)', photoURI: 'https://x.test/p.png' } },
    { rating: 5, text: '', authorAttribution: { displayName: 'Silent' } }
  ] });
  equal(r.reviews.length, 1);
  equal(r.reviews[0].text, 'Great stove');
  equal(r.reviews[0].profile, '');
  equal(r.reviews[0].photo, 'https://x.test/p.png');
  equal(r.score.count, 10);
});

test('no score or reviews from Google leaves the typed figures standing', () => {
  const r = shapeReviews({});
  equal(r.score, null);
  equal(r.reviews.length, 0);
});
