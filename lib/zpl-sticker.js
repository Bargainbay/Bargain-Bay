// Print a price sticker straight to the Zebra, in ZPL, instead of through Chrome's print window.
//
// WHY. The ZD421's Windows driver turns every page Chrome gives it by a quarter turn and fits it to the label its own
// way, so the sticker came out sideways and the wrong size whatever page or driver rotation was chosen. The driver's
// own test label printed perfectly, so the printer is fine. ZPL is the printer's native language: one bitmap that is
// exactly the label (100 x 150 mm = 800 x 1200 dots at 203 dpi, 8 dots per mm), no page, no scale, no rotation.
//
// HOW IT REACHES THE PRINTER. A web page cannot talk to a printer by itself. Zebra's free "Browser Print" app runs on
// the shop computer and listens on localhost:9100; this page sends it the ZPL. Nothing here changes the normal
// Chrome print, which stays as the fallback.
//
// Everything in this file runs in the browser. Only rgbaToZpl is pure (and tested); the rest needs a DOM.

export const LABEL_DOTS_W = 800;   // 100 mm
export const LABEL_DOTS_H = 1200;  // 150 mm
const SOURCE_W = 384;              // the sticker is 4 x 6 in = 384 x 576 CSS px; drawn onto 800 x 1200 dots (a 1.6% trim)
const SOURCE_H = 576;
export const BROWSER_PRINT = 'http://localhost:9100';

const HEX = '0123456789ABCDEF';

/**
 * RGBA pixels (a canvas's getImageData().data) to one ZPL label. Dark pixels print black.
 * ^PON keeps the printer's own "inverted" setting from turning the label upside down.
 */
export function rgbaToZpl(rgba, width, height, threshold = 170) {
  const rowBytes = Math.ceil(width / 8);
  const total = rowBytes * height;
  let hex = '';
  for (let y = 0; y < height; y++) {
    for (let bx = 0; bx < rowBytes; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        let on = 0;
        if (x < width) {
          const i = (y * width + x) * 4;
          const a = rgba[i + 3] / 255;
          // Transparent counts as white paper.
          const lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a);
          on = lum < threshold ? 1 : 0;
        }
        byte = (byte << 1) | on;
      }
      hex += HEX[byte >> 4] + HEX[byte & 15];
    }
  }
  return `^XA^PW${width}^LL${height}^LH0,0^PON^FO0,0^GFA,${total},${total},${rowBytes},${hex}^FS^XZ`;
}

async function toDataUrl(src) {
  const blob = await (await fetch(src)).blob();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read the logo.'));
    r.readAsDataURL(blob);
  });
}

/** Draw one on-screen .ptag sticker onto an 800 x 1200 canvas, white background, no dashed outline. */
export async function stickerToCanvas(el, css) {
  const clone = el.cloneNode(true);
  // An SVG drawn as an image cannot fetch anything, so the logo has to travel inside it.
  for (const img of clone.querySelectorAll('img')) img.setAttribute('src', await toDataUrl(img.getAttribute('src')));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SOURCE_W}" height="${SOURCE_H}">`
    + `<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">`
    + `<style>${css} .ptag { outline: none !important; }</style>${new XMLSerializer().serializeToString(clone)}`
    + `</div></foreignObject></svg>`;
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('Could not draw the sticker.'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = LABEL_DOTS_W;
  canvas.height = LABEL_DOTS_H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, LABEL_DOTS_W, LABEL_DOTS_H);
  ctx.drawImage(image, 0, 0, LABEL_DOTS_W, LABEL_DOTS_H);
  return canvas;
}

/** One ZPL label per sticker element. */
export async function stickersToZpl(elements, css) {
  const out = [];
  for (const el of elements) {
    const canvas = await stickerToCanvas(el, css);
    const { data } = canvas.getContext('2d').getImageData(0, 0, LABEL_DOTS_W, LABEL_DOTS_H);
    out.push(rgbaToZpl(data, LABEL_DOTS_W, LABEL_DOTS_H));
  }
  return out;
}

/** Send ZPL labels to the default printer through Zebra Browser Print. Errors carry a code the page words for staff. */
export async function sendToZebra(labels) {
  let device;
  try {
    const res = await fetch(`${BROWSER_PRINT}/default?type=printer`);
    if (!res.ok) throw new Error('bad status');
    device = await res.json();
  } catch {
    const e = new Error('Zebra Browser Print is not running on this computer.');
    e.code = 'NO_BROWSER_PRINT';
    throw e;
  }
  if (!device || !device.uid) {
    const e = new Error('Browser Print is running but has no default printer.');
    e.code = 'NO_PRINTER';
    throw e;
  }
  for (const data of labels) {
    // A plain string body keeps this a "simple" request: no CORS pre-flight for the local app to answer.
    const res = await fetch(`${BROWSER_PRINT}/write`, { method: 'POST', body: JSON.stringify({ device, data }) });
    if (!res.ok) {
      const e = new Error('The printer did not accept the label.');
      e.code = 'WRITE_FAILED';
      throw e;
    }
  }
  return device.name || device.uid;
}
