// The driver screens also run inside the phone app (built from the
// dispatch-platform repo, mobile/customers/rssolutions). The app injects
// window.Capacitor; in a browser there is nothing there and every caller below
// does nothing.
export function nativeApp() {
  if (typeof window === 'undefined') return null;
  const cap = window.Capacitor;
  return cap?.isNativePlatform?.() ? cap.Plugins?.DispatchNative || null : null;
}

// A call into the app must never break the screen: an older app build may not
// have the method yet.
export async function native(method, options) {
  const app = nativeApp();
  if (!app?.[method]) return null;
  try { return (await app[method](options)) || {}; } catch { return null; }
}

// Location follows the shift clock: on when a shift is running, off when it ends.
export function trackShift(shift, driverId) {
  if (!shift) return native('stopTracking');
  const since = Date.parse(shift.startedAt);
  return native('startTracking', { since: Number.isFinite(since) ? since : Date.now(), driverId: String(driverId || '') });
}
