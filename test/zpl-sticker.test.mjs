import { suite, test, equal, assert } from './_harness.mjs';
import { rgbaToZpl } from '../lib/zpl-sticker.js';

suite('zebra zpl');

// 16 x 2 pixels, left half black, right half white.
function halfBlack(w, h) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const v = x < w / 2 ? 0 : 255;
    px[i] = v; px[i + 1] = v; px[i + 2] = v; px[i + 3] = 255;
  }
  return px;
}

test('a label is one ZPL job with the bitmap size in its header and black as 1 bits', () => {
  const z = rgbaToZpl(halfBlack(16, 2), 16, 2);
  equal(z, '^XA^PW16^LL2^LH0,0^PON^FO0,0^GFA,4,4,2,FF00FF00^FS^XZ');
});

test('the real label is 800 x 1200 dots: 100 bytes a row, 120000 bytes', () => {
  const z = rgbaToZpl(halfBlack(800, 1200), 800, 1200);
  assert(z.startsWith('^XA^PW800^LL1200^LH0,0^PON^FO0,0^GFA,120000,120000,100,'));
  equal(z.length, '^XA^PW800^LL1200^LH0,0^PON^FO0,0^GFA,120000,120000,100,'.length + 240000 + '^FS^XZ'.length);
});

test('transparent pixels are white paper, not black ink', () => {
  const px = new Uint8ClampedArray(8 * 1 * 4); // all zero: black but fully transparent
  equal(rgbaToZpl(px, 8, 1), '^XA^PW8^LL1^LH0,0^PON^FO0,0^GFA,1,1,1,00^FS^XZ');
});
