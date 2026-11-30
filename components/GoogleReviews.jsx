import { GOOGLE_RATING, REVIEW_URL } from '../lib/constants';

// Our Google score, linking to the reviews themselves on Google. The figures are the ones in
// lib/constants (GOOGLE_RATING), read off the listing by hand.
const score = () => GOOGLE_RATING.stars.toFixed(1);

export function GoogleRatingLine() {
  return (
    <a className="g-rating" href={GOOGLE_RATING.url} target="_blank" rel="noopener noreferrer">
      <span className="g-stars" aria-hidden="true">★★★★★</span>
      <span><b>{score()}</b> on Google · {GOOGLE_RATING.count} reviews</span>
    </a>
  );
}

export default function GoogleReviews() {
  return (
    <section className="g-reviews" aria-label="Google reviews">
      <div className="g-reviews-score">
        <span className="g-reviews-num">{score()}</span>
        <div>
          <span className="g-stars" aria-hidden="true">★★★★★</span>
          <div>Rated {score()} out of 5 from {GOOGLE_RATING.count} Google reviews</div>
        </div>
      </div>
      <div className="g-reviews-actions">
        <a className="btn" href={GOOGLE_RATING.url} target="_blank" rel="noopener noreferrer">Read our reviews</a>
        <a className="g-reviews-write" href={REVIEW_URL} target="_blank" rel="noopener noreferrer">Bought from us? Leave a review</a>
      </div>
    </section>
  );
}
