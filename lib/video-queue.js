// Units on sale with no video yet: the list the floor works down. Same test of
// "on sale" as the photo list; sellers' and Vesta units are never on it.
import { getAvailable } from './inventory';
import { currentLocations } from './locations';

export async function unitsNeedingVideos() {
  const all = (await getAvailable()).filter((u) => !u.comingSoon);
  const todo = all.filter((u) => !u.video);
  let spots = new Map();
  try { spots = await currentLocations(todo.map((u) => u.id)); } catch { /* no spots */ }
  const units = todo.map((u) => ({
    sku: u.id, make: u.make || '', model: u.model || '', title: u.title || '',
    category: u.category || '', condition: u.condition || '', image: u.image || null,
    spot: spots.get(u.id)?.code || null,
  }));
  units.sort((a, b) => `${a.make} ${a.model} ${a.sku}`.localeCompare(`${b.make} ${b.model} ${b.sku}`));
  return { total: all.length, withVideo: all.length - todo.length, units };
}
