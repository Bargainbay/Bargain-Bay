// What has been switched on lately, in plain words. NO imports. The Manager reads
// this and the daily health email lists anything new, so the owner is never
// surprised by a feature. ADD A LINE HERE (newest first) with any change that
// messages somebody, adds a form to the website, or changes what staff must do.
export const WHATS_NEW = [
  { date: '2027-01-01', title: 'See why a card did not go through', how: 'Sell menu, Card payments (/admin/card-payments): every online card attempt in the last 60 days as paid, declined, held or never finished. When a customer says their card failed, look there first and offer e-transfer.' },
  { date: '2026-12-14', title: 'Tech briefs go to the technician', how: 'The brief for a service call is texted to whoever is assigned to the stop, not posted on the team board.' },
  { date: '2026-12-14', title: 'Sales pitches no longer go to reps', how: 'A visit-form message that is trying to sell US something is not queued or posted to the team. The office gets one email about it.' },
  { date: '2026-12-14', title: 'The Manager can see what the system sends', how: 'Every automatic text and email is now recorded for 60 days. Ask the Manager "what was that text?", "who is waiting for a call?" or "who booked a visit?".' },
  { date: '2026-12-12', title: 'Call-back queue for new leads', how: 'A new lead is assigned to a rep, who has 10 minutes to call. A miss passes it to the other rep; two misses texts the owner "Lead not called". Screen: /admin/flow-leads, where each message can be switched off.' },
  { date: '2026-11-30', title: 'Visit booking on the website', how: 'Anyone can ask for a time to come in and see a unit. It is a request, not a confirmed appointment: it emails sales and lands in My Day, and a person confirms it by text or phone. It does not hold the unit.' }
];

const DAY = 86400_000;
export const newSince = (days, now = Date.now(), list = WHATS_NEW) =>
  list.filter((n) => now - Date.parse(`${n.date}T05:00:00Z`) < days * DAY);
