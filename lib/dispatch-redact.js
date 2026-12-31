// What a sales login is never sent: what a stop bills, what it pays, what a van
// or a driver costs. Stripped on the server — a hidden box is not a permission.
// Cash to collect at the door stays: it is an instruction to the crew.
const stripJob = ({ payAmount, chargeAmount, ...job }) => job;

export function boardWithoutMoney(board) {
  const out = {};
  for (const [k, v] of Object.entries(board)) {
    out[k] = Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' && 'payAmount' in x ? stripJob(x) : x)) : v;
  }
  return out;
}

export const driversWithoutMoney = (list) => list.map(({ hourlyRate, paidAsOwner, ...d }) => d);

export const vehiclesWithoutMoney = (list) => list.map(
  ({ dayRate, day_rate, kmRate, km_rate, kmIncluded, km_included, carrierName, carrier_name, ...v }) => v
);

const MONEY_EVENTS = ['pay_set', 'charge_set', 'charge', 'invoiced'];
export const historyWithoutMoney = (events) => events.filter((e) => !MONEY_EVENTS.includes(e.event));

// A stop being added by somebody who may not price it.
export const stopWithoutMoney = ({ chargeAmount, payAmount, ...stop }) => stop;

// A van saved by somebody who may not see its terms: they stay exactly as they were.
export function vehicleKeepingTerms(body, current) {
  const { dayRate, kmRate, kmIncluded, fuelPaidBy, carrierName, ...rest } = body;
  return { ...rest, dayRate: current?.dayRate ?? null, fuelPaidBy: current?.fuelPaidBy, carrierName: current?.carrierName };
}
