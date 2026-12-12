// On/off switches for the speed-to-client automations (ideas 201-400). Anything
// that messages a CUSTOMER is off until somebody switches it on; office and
// staff messages follow their own declared default.
import { getSetting, setSetting } from './settings';

export const SWITCH_KEY = 'flow_switches';

export async function isOn(sw) {
  const saved = (await getSetting(SWITCH_KEY, null)) || {};
  const s = saved[sw.key];
  if (sw.audience === 'customer') return s?.on === true;
  return s ? s.on === true : sw.defaultOn !== false;
}

/** When it was switched on, so nothing reaches back before that moment. */
export async function onSince(key) {
  return ((await getSetting(SWITCH_KEY, null)) || {})[key]?.since || null;
}

export async function setSwitch(key, on, { now = new Date() } = {}) {
  const saved = (await getSetting(SWITCH_KEY, null)) || {};
  const since = on ? (saved[key]?.on ? saved[key].since : now.toISOString()) : null;
  await setSetting(SWITCH_KEY, { ...saved, [key]: { on: !!on, since } });
}
