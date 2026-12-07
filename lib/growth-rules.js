// What it takes to reach the monthly sales target, worked from what the shop
// actually did. Pure arithmetic: lib/growth.js reads the figures.
//
// Everything assumes the average appliance price and the sell-through rate stay
// where they are. It is a size of the job, not a forecast.
export const GROWTH_WINDOW_DAYS = 30;
export const MILESTONE_STEPS = [1.5, 2, 3, 4]; // multiples of today's pace
const MONTH = 30.4;
const n = (v) => Number(v) || 0;
const r1 = (v) => Math.round(v * 10) / 10;
const times = (need, have) => (have > 0 ? r1(need / have) : null);

// sales: { revenue (pre-tax, ours), unitRevenue, units } over windowDays.
// stock: { onSale, listValue } now. floor: { testedPerDay, repairedPerDay, waitingTest } or null.
export function growthPlan({ sales, stock = null, floor = null, target, windowDays = GROWTH_WINDOW_DAYS }) {
  const revenue = n(sales?.revenue);
  const units = n(sales?.units);
  const unitRevenue = n(sales?.unitRevenue);
  const monthly = (revenue / windowDays) * MONTH;
  const goal = n(target);
  if (!(goal > 0)) {
    return { target: null, windowDays, monthlyRunRate: Math.round(monthly), enoughData: false,
      note: 'No monthly sales target has been saved. Ask him what it is, then call this again with it.' };
  }
  if (!(revenue > 0) || !(units > 0) || !(unitRevenue > 0)) {
    return { target: goal, windowDays, monthlyRunRate: Math.round(monthly), enoughData: false,
      note: 'Not enough appliance sales in the window to size the target.' };
  }
  const avgUnit = unitRevenue / units;
  const unitShare = unitRevenue / revenue;          // appliances' share of revenue
  const unitsMonth = (units / windowDays) * MONTH;
  const onSale = stock ? n(stock.onSale) : null;
  const turn = onSale > 0 ? unitsMonth / onSale : null; // units sold per month per unit on sale

  const at = (money) => {
    const need = (money * unitShare) / avgUnit;
    return {
      revenue: money,
      timesToday: times(money, monthly),
      unitsPerMonth: Math.round(need),
      unitsPerDay: r1(need / MONTH),
      unitsOnSaleNeeded: turn ? Math.round(need / turn) : null
    };
  };
  const goalRow = at(goal);

  const levers = [];
  const lever = (key, label, have, need) => {
    if (have == null || need == null) return;
    levers.push({ key, label, now: r1(have), needed: r1(need), timesNeeded: times(need, have), stalled: !(have > 0) });
  };
  lever('sell', 'Appliances sold per day', unitsMonth / MONTH, goalRow.unitsPerDay);
  lever('stock', 'Appliances on sale at once', onSale, goalRow.unitsOnSaleNeeded);
  if (floor) {
    lever('testing', 'Units tested per working day', floor.testedPerDay, goalRow.unitsPerDay * (MONTH / 26));
  }
  // The biggest multiple is the tightest part. Nothing at all being done beats any multiple.
  const tightest = levers.filter((l) => l.key !== 'sell').sort((a, b) => (b.stalled - a.stalled) || (n(b.timesNeeded) - n(a.timesNeeded)))[0] || null;

  return {
    target: goal, windowDays, enoughData: true,
    monthlyRunRate: Math.round(monthly),
    gapPerMonth: Math.max(0, Math.round(goal - monthly)),
    timesToday: times(goal, monthly),
    averageAppliancePrice: Math.round(avgUnit),
    applianceShareOfRevenue: Math.round(unitShare * 100),
    unitsPerDayNow: r1(unitsMonth / MONTH),
    needed: goalRow,
    levers,
    tightest,
    milestones: [...MILESTONE_STEPS.map((x) => Math.round((monthly * x) / 10000) * 10000).filter((m) => m > monthly && m < goal), goal].map(at),
    assumes: 'Same average price and same sell-through as the last ' + windowDays + ' days. Before tax.'
  };
}
