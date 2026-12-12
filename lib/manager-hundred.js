// The 100 ideas of 2026-12-12, built in five parts of twenty. This file is the
// only thing the rest of the Manager imports, so wiring is done once.
//
//   1-20 money and tasks      (flow_look / flow_do)
//  21-40 stock and sales      (stockroom_look / stockroom_do)
//  41-60 delivery, customers  (road_look / road_do)
//  61-80 team and marketing   (people_look / people_do)
//  81-100 owner time, itself  (boss_look / boss_do)
import * as flow from './manager-h-flow';
import * as stock from './manager-h-stock';
import * as road from './manager-h-road';
import * as people from './manager-h-people';
import * as boss from './manager-h-boss';

export const PARTS = [flow, stock, road, people, boss];
const all = (key) => Object.assign({}, ...PARTS.map((p) => p[key] || {}));
const partOf = (name) => PARTS.find((p) => p.NAMES.has(name));

export const TOOLS_C100 = PARTS.flatMap((p) => p.TOOLS);
export const NAMES_C100 = new Set(TOOLS_C100.map((t) => t.name));
export const GATED_C100 = new Set(PARTS.flatMap((p) => [...p.GATED]));
export const JOBS_C100 = all('JOBS');
export const PLANS_C100 = all('PLANS');
export const IDEAS_C100 = all('IDEAS');
export const AFTER_C100 = { ...road.AFTER_H_ROAD, ...people.AFTER };
export const RULES_C100 = boss.RULES;
export const noteUsageC100 = boss.noteUsageBoss;
export const hearThumbC100 = boss.hearThumbBoss;

export const precheckC100 = (name, input, ctx) => partOf(name)?.precheck(name, input, ctx) ?? null;
export const readBackC100 = (name, input, ctx) => partOf(name)?.readBack(name, input, ctx) ?? name;
export const runToolC100 = (name, input, ctx, said) => partOf(name)?.run(name, input, ctx, said) ?? { error: 'Unknown tool.' };
