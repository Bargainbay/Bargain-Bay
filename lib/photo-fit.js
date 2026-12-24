// Stock photos hosted elsewhere (Vesta's store, links pasted on /admin/photos) carry whatever white
// margin their source had, so one appliance reads half the size of the next. /photo-fit trims that
// margin and pads to the same square the other photos use. No imports: pure, safe anywhere.
const HOSTS = new Set(['cdn.shopify.com', 'crdms.images.consumerreports.org', 'www.midea.com']);

export function canFit(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && HOSTS.has(u.hostname) && !u.port && !u.username;
  } catch { return false; }
}

export const fitImg = (url) => (url && canFit(url) ? `/photo-fit?u=${encodeURIComponent(url)}` : url);
