// What the shop grid is given: /shop and every /category page read it from here.
import { getAvailable } from './inventory';
import { getSession } from './auth';
import { decorate } from './pricing';
import { specFor } from './model-specs';
import { unitKeywords } from './keywords';
import { attributesFor } from './shop-attributes';
import { normalizeMake } from './make';
import { unitWidth } from './widths-server';

export async function shopUnits(session) {
  const who = session === undefined ? await getSession() : session;
  const units = await decorate(await getAvailable({ marketplace: true }), who);
  return units.map((u) => {
    const spec = specFor(u);
    return {
      ...u,
      make: normalizeMake(u.make),
      kw: unitKeywords(u, spec),
      // Size, type, depth, fuel… for the shop filters.
      ...attributesFor(u, spec, unitWidth(u))
    };
  });
}
