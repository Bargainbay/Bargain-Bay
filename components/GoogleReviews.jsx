'use client';
import { useEffect, useRef, useState } from 'react';
import { GOOGLE_RATING } from '../lib/constants';
import { loadGoogleMaps } from '../lib/maps';
import { shapeReviews } from '../lib/google-reviews';

// Our Google score and what customers wrote. The reviews are asked of Google in the shopper's
// browser, only once the section is on screen (each ask is billable), and never stored. If Google
// cannot be reached, the typed score in lib/constants (GOOGLE_RATING) and the link still show.

function Stars({ n = 5 }) {
  return <span className="g-stars" role="img" aria-label={`${n} out of 5 stars`}>{'★'.repeat(n)}<span className="g-stars-off">{'★'.repeat(5 - n)}</span></span>;
}

export function GoogleRatingLine() {
  return (
    <a className="g-rating" href={GOOGLE_RATING.url} target="_blank" rel="noopener noreferrer">
      <span className="g-stars" aria-hidden="true">★★★★★</span>
      <span><b>{GOOGLE_RATING.stars.toFixed(1)}</b> on Google · {GOOGLE_RATING.count} reviews</span>
    </a>
  );
}

async function readPlace() {
  const maps = await loadGoogleMaps();
  if (!maps) return null;
  // With loading=async the library loader appears a moment after the script does.
  for (let i = 0; i < 50 && !window.google?.maps?.importLibrary; i++) await new Promise((r) => setTimeout(r, 100));
  const { Place } = await window.google.maps.importLibrary('places');
  const place = new Place({ id: GOOGLE_RATING.placeId });
  await place.fetchFields({ fields: ['rating', 'userRatingCount', 'reviews'] });
  return place;
}

export default function GoogleReviews() {
  const ref = useRef(null);
  const [live, setLive] = useState({ score: null, reviews: [] });

  useEffect(() => {
    if (!GOOGLE_RATING.placeId || !ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    let on = true;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      readPlace()
        .then((place) => { if (on && place) setLive(shapeReviews(place)); })
        .catch((e) => console.warn('Google reviews unavailable:', e?.message || e));
    }, { rootMargin: '300px' });
    seen.observe(ref.current);
    return () => { on = false; seen.disconnect(); };
  }, []);

  const stars = live.score?.stars ?? GOOGLE_RATING.stars;
  const count = live.score?.count ?? GOOGLE_RATING.count;
  return (
    <section className="g-reviews" aria-label="Google reviews" ref={ref}>
      <div className="g-reviews-head">
        <div className="g-reviews-score">
          <span className="g-reviews-num">{stars.toFixed(1)}</span>
          <div>
            <Stars n={Math.round(stars)} />
            <div>Rated {stars.toFixed(1)} out of 5 from {count} Google reviews</div>
          </div>
        </div>
        <div className="g-reviews-actions">
          <a className="btn" href={GOOGLE_RATING.url} target="_blank" rel="noopener noreferrer">{live.reviews.length ? 'All reviews' : 'Read our reviews'}</a>
          <a className="g-reviews-write" href={GOOGLE_RATING.writeUrl} target="_blank" rel="noopener noreferrer">Bought from us? Leave a review</a>
        </div>
      </div>
      {live.reviews.length > 0 && (
        <>
          <ul className="g-review-list">
            {live.reviews.map((r, i) => (
              <li key={i} className="g-review">
                <div className="g-review-who">
                  {r.photo && <img src={r.photo} alt="" width="32" height="32" referrerPolicy="no-referrer" loading="lazy" />}
                  <div>
                    {r.profile ? <a href={r.profile} target="_blank" rel="noopener noreferrer"><b>{r.author}</b></a> : <b>{r.author}</b>}
                    <div className="g-review-when">{r.when}</div>
                  </div>
                </div>
                <Stars n={r.stars} />
                <p>{r.text}</p>
              </li>
            ))}
          </ul>
          <div className="g-review-source" translate="no">Reviews from Google Maps, most relevant first</div>
        </>
      )}
    </section>
  );
}
