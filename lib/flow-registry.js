// Ideas 201-400, gathered in one place for the API, the cron and the reports.
import * as leads from './flow-leads';
import * as delivery from './flow-delivery';
import * as sales from './flow-sales';
import * as office from './flow-office';

export const MODULES = [leads, delivery, sales, office];
export const FLOW_ACTIONS = Object.assign({}, ...MODULES.map((m) => m.ACTIONS));

export const actionFor = (name) => (Object.prototype.hasOwnProperty.call(FLOW_ACTIONS, name) ? FLOW_ACTIONS[name] : null);

export async function flowCronTick({ now = new Date() } = {}) {
  const errors = [];
  for (const m of MODULES) {
    try { await m.cronTick({ now }); } catch (e) { console.error('flow tick', e?.message || e); errors.push(e?.message || 'failed'); }
  }
  return errors.length ? { error: errors.join('; ') } : { ok: true };
}

export async function flowReportSections({ now = new Date(), days = 1 } = {}) {
  const out = [];
  for (const m of MODULES) {
    try { out.push(...(await m.reportSections({ now, days })).map((s) => [s.title, s.lines])); } catch (e) { console.error('flow report', e?.message || e); }
  }
  return out.filter(([, lines]) => lines?.length);
}
