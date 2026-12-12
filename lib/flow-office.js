// Office slice of ideas 201-400 (341-400): customer service cases, the dispatcher's day,
// the owner's numbers and the switches. Nothing here moves money.
import { hasDb } from './db';
import { SW, config, saveConfig, clip } from './flow-office-common';
import * as cases from './flow-office-cases';
import * as day from './flow-office-dispatch';
import * as nums from './flow-office-numbers';
import { allSwitches, toggle, stopAllCustomer } from './flow-office-switches';
import { torontoToday } from './constants';
import { addDays } from './manager-auto-rules';

export const SWITCHES = Object.values(SW);

const admin = (actor) => { if (!actor?.admin) throw new Error('Only the owner can do that.'); };
const staff = (handler) => ({ who: 'staff', handler });
const owner = (handler) => ({ who: 'admin', handler: (body, actor) => { admin(actor); return handler(body, actor); } });

async function configSave(body) {
  const patch = {};
  if (body.goodwill !== undefined) patch.goodwill = String(body.goodwill).split('\n').map((s) => clip(s, 80)).filter(Boolean).slice(0, 20);
  if (body.farDays !== undefined) {
    patch.farDays = Object.fromEntries(String(body.farDays).split('\n').map((l) => l.match(/^\s*(.+?)\s*[=:]\s*(Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i)).filter(Boolean)
      .map((m) => [m[1].toLowerCase(), m[2][0].toUpperCase() + m[2].slice(1).toLowerCase()]));
  }
  if (body.duty !== undefined) patch.duty = Object.fromEntries(Object.entries(body.duty).map(([d, e]) => [d, clip(e, 120).toLowerCase()]).filter(([, e]) => e));
  for (const k of ['noticeHours', 'missedLeadCost', 'lateStopCost']) if (body[k] !== undefined) patch[k] = Math.max(0, Number(body[k]) || 0);
  if (body.targets) {
    const cur = (await config()).targets;
    patch.targets = Object.fromEntries(Object.keys(cur).map((k) => [k, Math.max(0, Number(body.targets[k] ?? cur[k]) || 0)]));
  }
  const before = await config();
  await saveConfig(patch);
  // Reps are told the notice rule when it changes, on the sales channel.
  if (patch.noticeHours !== undefined && patch.noticeHours !== before.noticeHours) {
    const { postToTeam } = await import('./receptionist');
    await postToTeam({ kind: 'sales', handoff: true, title: 'Same-day requests: new notice rule', lines: [`A same-day delivery or visit needs ${patch.noticeHours} hours notice. Do not promise sooner without the dispatcher.`] });
  }
  return { ok: true };
}

export const ACTIONS = {
  office_cases: staff(async (b) => ({ cases: await cases.listCases({ closed: !!b.closed }), kinds: cases.KINDS, goodwill: (await config()).goodwill })),
  office_case_new: staff((b, actor) => cases.openFlowCase({ kind: b.kind, detail: b.detail, name: b.name, phone: b.phone, email: b.email, orderNumber: b.orderNumber }, { by: actor })),
  office_case_update: staff(cases.updateCase),
  office_case_checks: staff(cases.saveChecks),
  office_case_photos: staff(cases.askForPhotos),
  office_case_visit: staff(cases.bookVisit),
  office_case_part: staff(cases.partOrdered),
  office_case_ask: staff(cases.askOwner),
  office_case_decide: owner(cases.decide),
  office_case_goodwill: staff(cases.applyGoodwill),
  office_case_resolve: staff(cases.resolveCase),
  office_case_close: staff(cases.closeCase),
  office_days_near: staff(async (b) => ({ days: await cases.daysNear(b.city) })),
  office_day: staff(async (b) => ({ view: await day.dayView(b.day || addDays(torontoToday(), 1)), close: await day.closeout() })),
  office_change_reason: staff(day.changeReason),
  office_move: staff(day.moveStops),
  office_backup: staff(day.setBackup),
  office_use_backup: staff(day.useBackup),
  office_close_day: staff(day.closeDay),
  office_told: staff((b) => nums.toldClient(b.q)),
  office_numbers: owner((b) => nums.numbers({ days: [7, 30].includes(Number(b.days)) ? Number(b.days) : 7 })),
  office_warning: owner(nums.decideWarning),
  office_trial: owner(nums.addTrial),
  office_config: owner(configSave),
  office_switches: staff(() => allSwitches()),
  office_switch_set: owner((b, actor) => toggle(String(b.key || ''), !!b.on, actor)),
  office_stop_all: owner((b, actor) => stopAllCustomer(actor)),
  office_standards: { who: 'driver', handler: async (b, actor) => ({
    standards: (await nums.standards()).filter((s) => b.role !== 'rep' ? s.role === 'crew' : s.role === 'rep')
      .map((s) => ({ key: s.key, text: s.text, unit: s.unit, mine: s.people.find((p) => p.email === String(actor?.email || '').toLowerCase()) || null })),
    noticeHours: (await config()).noticeHours }) }
};

export async function cronTick({ now = new Date() } = {}) {
  if (!hasDb()) return {};
  const out = {};
  const jobs = { imported: cases.importCases, cases: cases.caseTick, dispatch: day.dispatchTick, numbers: nums.numbersTick };
  for (const [name, fn] of Object.entries(jobs)) {
    try { out[name] = await fn({ now }); } catch (e) { console.error(`flow-office ${name} failed`, e.message); out[name] = { error: e.message }; }
  }
  return out;
}

export const reportSections = async (opts) => {
  if (!hasDb()) return [];
  try { return await nums.reportSections(opts); } catch (e) { console.error('flow-office report failed', e.message); return []; }
};
