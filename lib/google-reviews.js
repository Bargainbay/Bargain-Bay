// Shaping what Google's Places service returns for our listing. NO IMPORTS (runs in the browser).
// Google's terms: show the author's name (linked to their profile), do not alter the words, say the
// reviews are from Google, and do not store them. Nothing here is saved anywhere.

export function shapeReviews(place, limit = 5) {
  const list = (place?.reviews || []).map((r) => {
    const text = typeof r.text === 'string' ? r.text : r.text?.text || '';
    return {
      author: r.authorAttribution?.displayName || 'Google user',
      profile: safeUrl(r.authorAttribution?.uri),
      photo: safeUrl(r.authorAttribution?.photoURI),
      stars: Math.max(0, Math.min(5, Math.round(Number(r.rating) || 0))),
      when: r.relativePublishTimeDescription || '',
      text: text.trim()
    };
  }).filter((r) => r.text && r.stars);
  const rating = Number(place?.rating);
  const count = Number(place?.userRatingCount);
  return {
    // The live score when Google gives one; otherwise the caller keeps the typed figures.
    score: rating > 0 && rating <= 5 && count > 0 ? { stars: rating, count } : null,
    reviews: list.slice(0, limit)
  };
}

function safeUrl(u) {
  const s = String(u || '');
  return /^https:\/\//.test(s) ? s : '';
}
