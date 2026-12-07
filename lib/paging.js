// Page numbers to offer: the first, the last, and the ones around where you are. null = a gap.
// NO IMPORTS.
export function pageList(current, pages) {
  const keep = [...new Set([1, current - 1, current, current + 1, pages])].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  keep.forEach((n, i) => {
    const prev = keep[i - 1];
    if (i && n - prev === 2) out.push(prev + 1);
    else if (i && n - prev > 2) out.push(null);
    out.push(n);
  });
  return out;
}
