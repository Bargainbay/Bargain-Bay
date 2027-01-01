// The receptionist's second hundred skills, gathered in one place. Each module
// exports ACTIONS and may export cronTick, reportSections and PROMPT.
import * as sales from './rx-sales';
import * as service from './rx-service';
import * as guard from './rx-guard';
import * as ops from './rx-ops';
import * as solve from './rx-solve';

export const MODULES = [sales, service, guard, ops, solve];
export const RX_ACTIONS = Object.assign({}, ...MODULES.map((m) => m.ACTIONS));

/** Null when the action is not one of ours. */
export async function runRx(action, body) {
  return Object.prototype.hasOwnProperty.call(RX_ACTIONS, action) ? RX_ACTIONS[action].handler(body) : null;
}

export async function rxCronTick({ now = new Date() } = {}) {
  const errors = [];
  for (const m of MODULES) {
    if (!m.cronTick) continue;
    try { await m.cronTick({ now }); } catch (e) { console.error('receptionist tick', e.message); errors.push(e.message); }
  }
  return errors.length ? { error: errors.join('; ') } : { ok: true };
}

export async function rxReportSections({ now = new Date(), days = 1 } = {}) {
  const out = [];
  for (const m of MODULES) {
    if (!m.reportSections) continue;
    try { out.push(...(await m.reportSections({ now, days })).map((s) => [s.title, s.lines])); } catch (e) { console.error('receptionist report section', e.message); }
  }
  return out.filter(([, lines]) => lines?.length);
}
