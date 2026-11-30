// "Auto" sticker size: the label takes its shape from the PAPER the printer has
// loaded, instead of declaring one and hoping they match.
//
// IMPORTS NOTHING. Bargain Bay and RS Ops each carry an identical copy.
//
// Why: every fixed format sets its own @page size. A printer whose label stock is
// narrower than that (a roll loaded the other way round, a 1 x 1 or 1.25 in
// stock) cuts off the right-hand side, so only the QR comes out. Auto sets no
// page size and draws everything in page units, with the QR above the text when
// the label is upright or square. Paper wider than 7 in is not a label, so it
// keeps the on-screen 2.25 x 1.25 in sticker.
//
// --n on the headline element is how many characters one line has to hold.

export const AUTO_LABEL = 'Auto — fits my printer’s label';

export function autoFitCss({ label, head, small }) {
  const box = `.f-auto ${label}`;
  const detail = small.map((s) => `${box} ${s}`).join(', ');
  return `
  @media print and (max-width: 7in) {
    ${box} { width: 100vw !important; height: 99vh !important; padding: 4vmin !important; gap: 3vmin !important;
      flex-direction: row; justify-content: flex-start; text-align: left; }
    ${box} .q { width: min(88vh, 46vw) !important; height: min(88vh, 46vw) !important; }
    ${box} .t { flex: 1; min-width: 0; }
    ${box} ${head} { font-size: min(14vh, calc(70vw / var(--n, 12))) !important; }
    ${detail} { font-size: min(7.5vh, 4.1vw) !important; }
  }
  @media print and (max-width: 1.7in) {
    ${detail} { display: none; }
  }
  @media print and (max-width: 7in) and (max-aspect-ratio: 13/10) {
    ${box} { flex-direction: column; justify-content: center; text-align: center; }
    ${box} .q { width: min(90vw, 64vh) !important; height: min(90vw, 64vh) !important; }
    ${box} .t { flex: none; width: 100%; }
    ${box} ${head} { font-size: min(9vh, calc(140vw / var(--n, 12))) !important; }
    ${detail} { display: none; }
  }
  @media print and (max-width: 7in) and (max-aspect-ratio: 3/4) {
    ${detail} { display: block; font-size: min(4.5vh, 7.5vw) !important; }
  }
`;
}

// ---- A size picked or typed on the labels page, in inches. -------------------
// Same layout rules as Auto, but worked out here so the page and the paper are
// exactly the size asked for, on screen and on the printer.

export const SIZE_PRESETS = [[3, 2], [4, 2], [4, 6], [1.25, 2.25]];
export const MIN_IN = 0.75;
export const MAX_IN = 8;

export function sizeFrom(w, h) {
  const n = (v) => Math.round(Number(v) * 100) / 100;
  const size = { w: n(w), h: n(h) };
  const ok = (v) => v >= MIN_IN && v <= MAX_IN;
  return ok(size.w) && ok(size.h) ? size : null;
}

export function sizedCss({ w, h }, { label, head, small }) {
  const box = `.f-size ${label}`;
  const detail = small.map((s) => `${box} ${s}`).join(', ');
  const inch = (v) => `${+v.toFixed(3)}in`;
  const side = Math.min(w, h);
  const stacked = w / h <= 1.3;
  const showDetail = stacked ? w / h <= 0.75 : w > 1.7;
  const qr = stacked ? Math.min(0.9 * w, 0.64 * h) : Math.min(0.88 * h, 0.46 * w);
  const headMax = stacked ? 0.09 * h : 0.14 * h;
  const headRun = stacked ? 1.4 * w : 0.7 * w;
  const fine = stacked ? Math.min(0.045 * h, 0.075 * w) : Math.min(0.075 * h, 0.041 * w);
  return `
  ${box} { width: ${inch(w)}; height: ${inch(h)}; padding: ${inch(0.04 * side)}; gap: ${inch(0.03 * side)};
    flex-direction: ${stacked ? 'column' : 'row'}; justify-content: ${stacked ? 'center' : 'flex-start'};
    text-align: ${stacked ? 'center' : 'left'}; }
  ${box} .q { width: ${inch(qr)}; height: ${inch(qr)}; }
  ${box} .t { flex: ${stacked ? 'none' : '1'}; min-width: 0; width: ${stacked ? '100%' : 'auto'}; }
  ${box} ${head} { font-size: min(${inch(headMax)}, calc(${inch(headRun)} / var(--n, 12))) !important; }
  ${detail} { display: ${showDetail ? 'block' : 'none'}; font-size: ${inch(fine)} !important; }
  @media print { ${box} { height: ${inch(h * 0.99)}; } }
`;
}
