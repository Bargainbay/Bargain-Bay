// Loads the Black Friday slides: the saved lots, brought up to date with the live catalogue and saved again when a deal
// appears or changes.
import { getSettingStrict, setSetting } from './settings';
import { mergeLots, lotsToSlides } from './bf-lots';

// One key per sale. A new sale uses a new key rather than editing this one.
export const LOTS_KEY = 'bf_lots_2026_all';

export async function loadSlides(liveUnits = []) {
  // An unreadable catalogue looks like everything sold. Show nothing instead.
  if (!liveUnits.length) return [];
  let saved;
  try { saved = await getSettingStrict(LOTS_KEY, []); } catch {
    // Cannot read what has been shown before: draw what is live and write nothing, so no SOLD record is overwritten.
    return lotsToSlides(mergeLots([], liveUnits), liveUnits);
  }
  const lots = Array.isArray(saved) ? saved : [];
  const next = mergeLots(lots, liveUnits);
  if (next !== lots) await setSetting(LOTS_KEY, next).catch(() => {});
  return lotsToSlides(next, liveUnits);
}
