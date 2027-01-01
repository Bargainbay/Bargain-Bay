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
