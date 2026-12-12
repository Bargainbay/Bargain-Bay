// Stops a clock-out only when its switch is on. Any failure lets the person go.
import { SWITCHES, clockoutBlockers } from './flow-leads';
import { isOn } from './flow-switches';

export async function clockOutStop(email) {
  try {
    const sw = SWITCHES.find((s) => s.key === 'flow_leads_clockout');
    if (!(await isOn(sw))) return null;
    const left = await clockoutBlockers(email);
    return left.length ? `Call these first, or give a reason on the Call now screen: ${left.join(', ')}` : null;
  } catch { return null; }
}
