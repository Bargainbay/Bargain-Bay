// Microsoft Clarity (session recordings, heatmaps) and the TikTok pixel.
// Client-safe. Both follow the Google tag's rule (live shop, public pages only)
// and stay off if their ID is blanked.
import { gaAllowed } from './gtag.js';

export const CLARITY_ID = process.env.NEXT_PUBLIC_CLARITY_ID || 'znwp4ba2gs';
export const TIKTOK_PIXEL_ID = process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID || 'DC9FMEBC77UC1HL6ML8G';

// Neither tool can be given a cleaned address, so an address carrying somebody's
// personal link is not tracked at all.
const PRIVATE_PARAMS = /[?&](e|t|token|email|phone)=/i;

export function visitorToolsAllowed() {
  return gaAllowed() && !PRIVATE_PARAMS.test(window.location.search || '');
}

export function loadScript(src) {
  const s = document.createElement('script');
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

export function ensureClarity(id = CLARITY_ID) {
  if (!id || window.clarity) return;
  window.clarity = function clarity() { (window.clarity.q = window.clarity.q || []).push(arguments); };
  loadScript(`https://www.clarity.ms/tag/${id}`);
}

// TikTok's own queueing stub, so an event fired before their script arrives is kept.
export function ensureTikTok(id = TIKTOK_PIXEL_ID) {
  if (!id || window.ttq) return;
  window.TiktokAnalyticsObject = 'ttq';
  const ttq = (window.ttq = []);
  for (const m of ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie', 'holdConsent', 'revokeConsent', 'grantConsent']) {
    ttq[m] = (...args) => { ttq.push([m, ...args]); };
  }
  ttq._i = { [id]: [] };
  ttq._i[id]._u = 'https://analytics.tiktok.com/i18n/pixel/events.js';
  ttq._t = { [id]: Date.now() };
  ttq._o = { [id]: {} };
  loadScript(`https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(id)}&lib=ttq`);
}

export function tiktokEvent(name, { ids = [], value, currency = 'CAD' } = {}, id = TIKTOK_PIXEL_ID) {
  try {
    if (!id || !visitorToolsAllowed()) return;
    ensureTikTok(id);
    window.ttq.track(name, {
      contents: ids.map((x) => ({ content_id: String(x), content_type: 'product' })),
      value: Number(value) || 0,
      currency
    });
  } catch { /* tracking must never break the shop */ }
}
