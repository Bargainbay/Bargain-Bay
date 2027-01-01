// The work board's arithmetic. No imports, so it can be tested without a database.
export function pace({ today, target, days = [] }) {
  const [y, m, d] = today.split('-').map(Number);
  const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const byDay = new Map(days.map((x) => [x.d, x.revenue]));
  const mtd = days.reduce((a, x) => a + x.revenue, 0);
  const todaySales = byDay.get(d) || 0;
  const left = inMonth - d + 1; // today included
  // Worked from what was sold BEFORE today, so today's bar does not move its own goal.
  const needToday = target ? Math.max(0, target - (mtd - todaySales)) / left : null;
  return {
    mtd, todaySales, left, needToday,
    series: Array.from({ length: d }, (_, i) => byDay.get(i + 1) || 0)
  };
}

// Unpaid invoices and open quotes in one list, most money first: who to ring.
export function chaseList(invoices, quotes, limit = 12) {
  return [
    ...invoices.map((i) => ({ kind: 'owes', amount: i.balance, name: i.name, phone: i.phone, ref: i.number, age: i.age })),
    ...quotes.map((q) => ({ kind: 'quote', amount: q.total, name: q.name, phone: q.phone, ref: q.number, age: q.age, expiresIn: q.expiresIn }))
  ].filter((x) => x.amount > 0.005).sort((a, b) => b.amount - a.amount).slice(0, limit);
}

// Goals and to-dos typed on the board. Everything from the browser is trimmed
// and capped here before it is saved.
const text = (v) => String(v ?? '').trim().slice(0, 200);
const id = (v) => text(v).slice(0, 40) || Math.random().toString(36).slice(2, 10);
export function cleanPlan(plan) {
  const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
  return {
    goals: list(plan?.goals, 20).map((g) => ({
      id: id(g?.id), title: text(g?.title),
      steps: list(g?.steps, 20).map((s) => ({ t: text(s?.t), done: s?.done === true })).filter((s) => s.t)
    })).filter((g) => g.title),
    todos: list(plan?.todos, 50).map((t) => ({ id: id(t?.id), text: text(t?.text), done: t?.done === true })).filter((t) => t.text)
  };
}

// Goals loaded onto the board for 2027, once. No money figures here: this repository is public.
export const GOALS_2027 = [
  'Hit the 2027 monthly sales goal by December',
  'Reach the Profit 3 that pays the owners’ 2027 draw',
  'Dispatch and floor run without me',
  'Hand off money and admin',
  'Price limits replace sales approvals',
  'Hand off stock buying with a cash limit'
].map((title, i) => ({ id: `y27-${i + 1}`, title, steps: [] }));

/** The board's plan with the 2027 goals added after whatever is already on it. */
export function with2027Goals(plan) {
  const now = cleanPlan(plan);
  const have = new Set(now.goals.map((g) => g.title.toLowerCase()));
  return cleanPlan({ ...now, goals: [...now.goals, ...GOALS_2027.filter((g) => !have.has(g.title.toLowerCase()))] });
}
