// Every on/off switch in one list: the four speed-to-client modules and the Manager's customer messages.
import { isOn, onSince, setSwitch } from './flow-switches';
import { autoState, setAutoJob } from './manager-auto';

const MODULES = [
  ['Leads and calls back', () => import('./flow-leads')],
  ['Delivery times', () => import('./flow-delivery')],
  ['Sales', () => import('./flow-sales')],
  ['Cases, dispatch and reports', () => import('./flow-office')]
];

export async function allSwitches() {
  const out = [];
  const missing = [];
  for (const [group, load] of MODULES) {
    let mod = null;
    try { mod = await load(); } catch (e) { console.error('switches:', group, e.message); missing.push(group); }
    for (const s of mod?.SWITCHES || []) out.push({ ...s, group, on: await isOn(s), since: await onSince(s.key) });
  }
  try {
    for (const j of Object.values(await autoState())) {
      out.push({ key: `manager:${j.key}`, label: j.label, audience: j.audience === 'customer' ? 'customer' : j.audience === 'staff' ? 'staff' : 'office', group: 'Manager’s automatic jobs', on: j.on, since: j.since });
    }
  } catch (e) { console.error('switches: manager jobs', e.message); missing.push('Manager’s automatic jobs'); }
  return { switches: out, missing };
}

export async function toggle(key, on, actor) {
  if (!actor?.admin) throw new Error('Only the owner changes switches.');
  const { switches } = await allSwitches();
  if (!switches.some((s) => s.key === key)) throw new Error('There is no such switch.');
  if (key.startsWith('manager:')) await setAutoJob(key.slice(8), !!on);
  else await setSwitch(key, !!on);
  return { ok: true };
}

/** The kill switch: every automatic message to customers, off at once. */
export async function stopAllCustomer(actor) {
  if (!actor?.admin) throw new Error('Only the owner changes switches.');
  const { switches, missing } = await allSwitches();
  let stopped = 0;
  for (const s of switches.filter((x) => x.audience === 'customer' && x.on)) { await toggle(s.key, false, actor); stopped++; }
  return { ok: true, stopped, missing };
}
