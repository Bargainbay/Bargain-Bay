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
