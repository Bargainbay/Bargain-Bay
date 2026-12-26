// What a unit is CALLED, built from the confirmed specs for its model, so a bare tracker row ("LG Range") never
// reaches the website or a price sticker. Nobody has to type a title: lib/spec-finder.js finds the specs and this
// turns them into words. A model with no specs yet keeps its own name (the Manager lists it until it has them).
import { specFor } from './model-specs';
import { feedTitle } from './feed-title';

export function withHeadline(u) {
  if (!u || u.vesta || u.marketplace) return u;
  const spec = specFor(u);
  if (!spec?.configuration) return u;
  const full = feedTitle(u, spec).replace(/\s*\([^()]*\)$/, '');
  const capacity = String(spec.capacity || '').trim();
  const finish = spec.finish && !/^none$/i.test(spec.finish) ? String(spec.finish).trim() : '';
  // The sticker has two lines: what it is, then what sells it. The model number sits under them.
  let name = full;
  const model = String(u.model || '').trim();
  if (model && name.endsWith(` - ${model}`)) name = name.slice(0, -(model.length + 3));
  if (finish && name.endsWith(`, ${finish}`)) name = name.slice(0, -(finish.length + 2));
  name = name.replace(/\s\d+(\.\d+)? Cu Ft\b/i, '').replace(/\s+/g, ' ').trim();
  const detail = [capacity.replace(/cu\.? ?ft\.?/i, 'cu ft'), finish].filter(Boolean).join(' · ');
  return { ...u, title: full, headline: name, detail };
}
