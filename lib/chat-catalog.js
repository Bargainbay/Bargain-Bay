// What the website chat knows is for sale: our own live stock, at public prices.
// Read fresh for every reply, never cached across visitors (a shopper holding an accepted offer is
// priced differently from everybody else).
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { money, productPath, publicSku } from './constants';
import { isFinalSale } from './return-rules';
import { specFor } from './model-specs';

export function catalogueLine(u, s) {
  const was = u.compareAt && u.compareAt > u.price ? ` (retail ${money(u.compareAt)})` : '';
  const flags = [
    u.comingSoon ? `${u.comingSoon.label.toUpperCase()}: pre-order only, not here and not tested yet` : '',
    isFinalSale(u.price, u.compareAt, u.id) ? 'final sale' : '',
    u.warrantyMonths ? `${u.warrantyMonths}-month warranty` : ''
  ].filter(Boolean).join('; ');
  const base = `- [${publicSku(u.id)}] ${u.title || `${u.make} ${u.model}`} — ${u.make} ${u.model} — ${u.category} — ${u.condition} — ${money(u.price)}${was}${flags ? ` — ${flags}` : ''} — link: ${productPath(u)}`;
  if (!s) return base;
  const dims = s.width_in || s.height_in || s.depth_in
    ? `${s.width_in ?? '?'}"W x ${s.height_in ?? '?'}"H x ${s.depth_in ?? '?'}"D` : null;
  const parts = [s.configuration, s.capacity, s.fuel, dims, s.finish].filter(Boolean);
  const feat = Array.isArray(s.key_features) && s.key_features.length ? `; features: ${s.key_features.slice(0, 6).join(', ')}` : '';
  return `${base}\n    specs: ${parts.join(' | ')}${feat}`;
}

// The catalogue block of the chat's instructions. An empty or unreadable stock list is said as
// "I can't see stock", never as "we have nothing".
export async function chatCatalogue({ read = async () => decorate(await getAvailable(), null) } = {}) {
  let units = [];
  try { units = await read(); } catch (e) { console.error('chat stock read failed:', e.message); }
  if (!units.length) {
    return 'CATALOGUE — the live stock list cannot be read right now. Do not say anything is or is not in stock, and do not quote prices. Ask the shopper to check /shop or to call or text us.';
  }
  const ready = units.filter((u) => !u.comingSoon);
  const soon = units.filter((u) => u.comingSoon);
  return [
    `CATALOGUE — ${ready.length} units in stock now:`,
    ...ready.map((u) => catalogueLine(u, specFor(u))),
    soon.length ? `\nCOMING SOON — ${soon.length} units that can only be pre-ordered:` : '',
    ...soon.map((u) => catalogueLine(u, specFor(u)))
  ].filter(Boolean).join('\n');
}
