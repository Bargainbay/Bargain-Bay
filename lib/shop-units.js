// What the shop grid is given: /shop and every /category page read it from here.
import { getAvailable } from './inventory';
import { getSession } from './auth';
import { decorate } from './pricing';
import { specFor } from './model-specs';
import { unitKeywords } from './keywords';
import { styleFor } from './styles';
import { normalizeMake } from './make';
import { unitWidth } from './widths-server';

export async function shopUnits(session) {
  const who = session === undefined ? await getSession() : session;
  const units = await decorate(await getAvailable({ marketplace: true }), who);
  return units.map((u) => ({
    ...u,
    make: normalizeMake(u.make),
    kw: unitKeywords(u, specFor(u)),
    widthIn: unitWidth(u),
    // Subcategory ("type") for the shop filter — French Door, Front Load, etc.
    style: u.vesta ? u.style : styleFor(u, specFor(u))
  }));
}
