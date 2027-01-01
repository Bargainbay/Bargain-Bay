// Sales follow-through that does not depend on anyone remembering (ideas 301-340):
// the ten-minute jobs, the reports, and the small screen at /admin/flow-sales.
// The phone agent's part is lib/flow-sales-voice.js.
import { hasDb, query } from './db';
import { getSetting, setSetting } from './settings';
import { isOn, onSince } from './flow-switches';
import { getById } from './inventory';
import { sendSms } from './sms';
import { sendEmail, esc } from './email';
import { completeTask, logActivity } from './crm';
import { listLeads, setLeadStage } from './leads';
import { claim } from './receptionist-log';
import { clean, cleanPhone, postToTeam } from './receptionist';
import { LOST_REASONS, OPEN_STAGES } from './lead-rules';
import { SALES_EMAIL, money, productPath, phoneKey, formatPhone } from './constants';
import { SITE_URL } from './site';
import {
  SWITCH, BY, FREE_KEY, label, priceOf, dayOf, hourOf, weekday, rows, stock,
  textBlocked, taskFor, freeReps
} from './flow-sales-shared';
import { fits, budgetOf } from './unit-fit';
import { CONTACT_KINDS, escalateChase, waitingFor, ownerCommand } from './flow-sales-voice';

export { ACTIONS_VOICE, PROMPT, bookingBlock, ownerCommand } from './flow-sales-voice';
export const SWITCHES = Object.values(SWITCH);

const morning = (now) => hourOf(now) >= 9 && hourOf(now) < 12;

// ---------------------------------------------------------------- 304/305
async function chase(now) {
  const list = await rows(
    `SELECT DISTINCT c.phone_key AS phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = $1 AND t.done_at IS NULL AND t.title LIKE '%Call back%' AND c.phone_key IS NOT NULL
        AND t.created_at > $2::timestamptz - interval '7 days'
        AND EXISTS (SELECT 1 FROM receptionist_events e WHERE e.kind='call' AND e.phone_key = c.phone_key
                      AND e.at > t.created_at + interval '2 minutes' AND e.at <= $2::timestamptz)`, [BY, now.toISOString()]);
  let n = 0;
  for (const r of list) if (await escalateChase(await waitingFor(r.phone, now), r.phone, now) >= 2) n++;
  return n;
}

// ---------------------------------------------------------------- 325/336
async function eveningPhotos(now) {
  const since = await onSince(SWITCH.eveningPhotos.key);
  if (!since || hourOf(now) < 18 || hourOf(now) >= 21) return 0;
  const due = await rows(
    `SELECT id, phone_key AS phone, detail FROM receptionist_events e WHERE kind='fs_photos' AND phone_key IS NOT NULL
       AND at >= $1::timestamptz AND at > $2::timestamptz - interval '30 hours' AND at < $2::timestamptz - interval '10 minutes'
       AND NOT EXISTS (SELECT 1 FROM receptionist_events s WHERE s.kind='fs_photos_sent' AND s.ref = e.id::text)
     ORDER BY id LIMIT 20`, [since, now.toISOString()]);
  if (!due.length) return 0;
  const avail = await stock();
  let sent = 0;
  for (const e of due) {
    if (await textBlocked(e.phone)) continue;
    if (!await claim('fs_photos_sent', e.id)) continue;
    const units = String(e.detail).split(',').map((s) => avail.find((u) => String(u.id) === s)).filter(Boolean);
    if (!units.length) {
      await taskFor({ phone: e.phone, title: `Photos asked for, unit gone: ${e.detail}`, note: 'Call with something close.', dueOn: dayOf(now) });
      continue;
    }
    const videos = new Set((await rows('SELECT sku FROM unit_videos WHERE sku = ANY($1)', [units.map((u) => u.id)])).map((r) => r.sku));
    const body = `Bargain Bay, the photos you asked for:\n${units.map((u) => `${label(u)} ${money(priceOf(u))}${videos.has(u.id) ? ' (photos and video)' : ''} ${SITE_URL}${productPath(u)}`).join('\n')}\nNothing is held; prices can change. Reply STOP to opt out.`;
    const r = await sendSms({ to: e.phone, body }).catch(() => ({ ok: false }));
    if (r.ok) sent++;
    else await taskFor({ phone: e.phone, title: `Photos did not send: ${e.detail}`, note: 'Send them by hand.', dueOn: dayOf(now) });
  }
  return sent;
}

// ---------------------------------------------------------------- 326 only when something changed
// "Still deciding" means somebody has actually talked to them. A lead that is new or only
// contacted is mostly a cold business off an imported list.
const TALKING = ['conversation', 'meeting', 'proposal'];

/** Close truck reminders whose day has passed, or whose lead was never in talks. */
async function tidyTruckTasks(now) {
  await rows(
    `UPDATE customer_tasks t SET done_at = $2::timestamptz, done_by = 'system', outcome = 'cleared: not worth a call'
      WHERE t.created_by = $1 AND t.done_at IS NULL AND t.title LIKE 'Truck in %'
        AND (substring(t.title from ' on ([0-9]{4}-[0-9]{2}-[0-9]{2}):') < $3
             OR NOT EXISTS (SELECT 1 FROM customers c JOIN leads l ON (l.phone_key = c.phone_key OR lower(l.email) = lower(c.email))
                             WHERE c.id = t.customer_id AND l.stage = ANY($4)))`,
    [BY, now.toISOString(), dayOf(now), TALKING]);
}

async function changed(now) {
  await tidyTruckTasks(now);
  if (!morning(now) || !await claim('fs_changed', dayOf(now))) return 0;
  const today = dayOf(now);
  let n = 0;
  const seen = await rows(
    `SELECT DISTINCT phone_key AS phone, upper(detail) AS sku FROM receptionist_events
      WHERE kind='shop_sku' AND phone_key IS NOT NULL AND at > $1::timestamptz - interval '45 days'`, [now.toISOString()]);
  if (seen.length) {
    const avail = new Map((await stock()).map((u) => [String(u.id).toUpperCase(), u]));
    for (const s of seen) {
      const u = avail.get(s.sku);
      if (!u) continue;
      const price = priceOf(u);
      const [old] = await rows('SELECT price::float8 AS price FROM flow_sales_watch WHERE phone_key=$1 AND sku=$2', [s.phone, s.sku]);
      if (old && price <= old.price - 20 && n < 15) {
        if (await taskFor({ phone: s.phone, title: `Price drop on ${u.id}: ${money(old.price)} to ${money(price)}`, note: `${label(u)}. They showed interest: ring them.`, dueOn: today })) n++;
      }
      if (!old || price !== old.price) {
        await rows(`INSERT INTO flow_sales_watch (phone_key, sku, price) VALUES ($1,$2,$3)
                    ON CONFLICT (phone_key, sku) DO UPDATE SET price = EXCLUDED.price, at = now()`, [s.phone, s.sku, price]);
      }
    }
  }
  // A truck going to the town of an open lead in the next three days.
  const near = await rows(
    `SELECT l.id, l.contact_name, l.company, l.phone, l.email, l.owner_email, j.city, min(j.job_date)::text AS day
       FROM leads l JOIN jobs j ON length(j.city) >= 4 AND position(lower(j.city) in lower(l.address)) > 0
      WHERE l.stage = ANY($1) AND l.address IS NOT NULL AND j.status NOT IN ('cancelled','done','failed')
        AND j.job_date > $2::date AND j.job_date <= $2::date + 3
      GROUP BY l.id, j.city LIMIT 40`, [TALKING, today]);
  for (const l of near) {
    if (n >= 25) break;
    const week = Math.floor(Date.parse(`${today}T12:00:00Z`) / (7 * 86400000));
    if (!await claim('fs_truck', `${l.id}:${week}`)) continue;
    if (await taskFor({ phone: l.phone, email: l.email, name: l.contact_name || l.company, owner: l.owner_email, dueOn: today,
      title: `Truck in ${l.city} on ${l.day}: ${l.contact_name || l.company || `lead ${l.id}`}`, note: 'We are delivering near them. Worth a call if they are still deciding.' })) n++;
  }
  return n;
}

// ---------------------------------------------------------------- 329 quotes about to expire
export async function expiringQuotes({ now = new Date(), days = 3 } = {}) {
  return rows(
    `SELECT q.id, q.number, q.name, q.email, q.total::float8 AS total, q.expires_at::text AS expires,
            to_jsonb(q)->>'sales_rep' AS rep
       FROM quotes q WHERE q.status = 'open' AND q.expires_at >= $1::date AND q.expires_at <= $1::date + $2::int
      ORDER BY q.total DESC NULLS LAST LIMIT 25`, [dayOf(now), days]);
}

async function expiring(now) {
  if (!morning(now)) return 0;
  const list = await expiringQuotes({ now });
  const fresh = [];
  for (const q of list) if (await claim('fs_expiring', q.id)) fresh.push(q);
  if (!fresh.length) return 0;
  for (const q of fresh) {
    await taskFor({ email: q.email, name: q.name, dueOn: dayOf(now), owner: q.rep && q.rep.includes('@') ? q.rep.toLowerCase() : null,
      title: `Quote ${q.number} expires ${q.expires}: ${money(q.total || 0)}`, note: 'Call before it runs out.' });
  }
  await sendEmail({ to: SALES_EMAIL, subject: `${fresh.length} quote${fresh.length === 1 ? '' : 's'} about to expire`,
    html: `<p>Largest first.</p><ul>${fresh.map((q) => `<li>${esc(q.number)} ${esc(q.name || q.email || '')}: ${esc(money(q.total || 0))}, expires ${esc(q.expires)}</li>`).join('')}</ul>` }).catch(() => {});
  return fresh.length;
}

// ---------------------------------------------------------------- 330 too expensive -> cheaper one
const CAT = {
  refrigerator: ['Refrigerator'], range: ['Range'], cooktop: ['Cooktop'], wall_oven: ['Wall Oven'], dishwasher: ['Dishwasher'],
  washer: ['Washer'], dryer: ['Dryer'], laundry_set: ['Washer', 'Dryer'], microwave: ['Microwave', 'Range Hood'], freezer: ['Freezer']
};

async function cheaper(now) {
  if (!morning(now) || !await claim('fs_cheaper', dayOf(now))) return 0;
  const wants = [];
  const quoted = await rows(
    `SELECT 'q' || i.id AS id, q.email, q.name, i.sku, (i.amount)::float8 AS price, to_jsonb(q)->>'sales_rep' AS owner
       FROM quotes q JOIN quote_items i ON i.quote_id = q.id
      WHERE q.lost_reason = 'price' AND i.sku IS NOT NULL AND q.created_at > $1::timestamptz - interval '90 days' LIMIT 50`, [now.toISOString()]);
  for (const q of quoted) {
    const old = await getById(q.sku).catch(() => null);
    if (old?.category) wants.push({ ...q, cats: [old.category], was: old });
  }
  const leads = await rows(
    `SELECT 'l' || id AS id, phone, email, contact_name AS name, owner_email AS owner, wanted_category, est_value::float8 AS price
       FROM leads WHERE stage = 'lost' AND lost_reason = 'price' AND est_value > 0 AND updated_at > $1::timestamptz - interval '90 days' LIMIT 50`, [now.toISOString()]);
  for (const l of leads) {
    if (!CAT[l.wanted_category]) continue;
    const [was] = await lookedAt(l.id.slice(1), '');
    wants.push({ ...l, cats: CAT[l.wanted_category], was });
  }
  const phoned = await rows(
    `SELECT 'p' || l.id || ':' || e.detail AS id, c.phone, c.name, upper(e.detail) AS sku
       FROM flow_sales_lost l JOIN customer_tasks t ON t.id = l.task_id JOIN customers c ON c.id = t.customer_id
       JOIN receptionist_events e ON e.kind='shop_sku' AND e.phone_key = l.phone_key
      WHERE l.reason = 'price' AND l.at > $1::timestamptz - interval '90 days' LIMIT 50`, [now.toISOString()]);
  for (const p of phoned) {
    const old = await getById(p.sku).catch(() => null);
    if (old?.category && Number(old.price) > 0) wants.push({ ...p, price: Number(old.price), cats: [old.category], was: old });
  }
  if (!wants.length) return 0;
  const avail = await stock();
  let n = 0;
  for (const w of wants) {
    if (n >= 10) break;
    // Cheaper, but still the same kind and size of thing.
    const same = (u) => w.cats.some((category) => fits(
      { category, title: w.was?.title || '', model: w.was?.model, price: w.price }, { ...u, price: priceOf(u) }, { low: 0.6, high: 0.9 }));
    const hit = avail.filter((u) => same(u) && String(u.id) !== String(w.sku || ''))
      .sort((a, b) => (b.make === w.was?.make) - (a.make === w.was?.make) || priceOf(b) - priceOf(a))[0];
    if (!hit || !await claim('fs_cheaper_hit', `${w.id}:${hit.id}`)) continue;
    if (await taskFor({ phone: w.phone, email: w.email, name: w.name, owner: w.owner && w.owner.includes('@') ? w.owner.toLowerCase() : null, dueOn: dayOf(now),
      title: `Cheaper one for ${w.name || 'a lost lead'}: ${hit.id} at ${money(priceOf(hit))}`, note: `They found ${money(w.price)} too much. ${label(hit)} ${SITE_URL}${productPath(hit)}` })) n++;
  }
  return n;
}

// ---------------------------------------------------------------- 333 new arrivals for waiting leads
const SEEN_KEY = 'flow_sales_seen_skus';

// What a lead really looked at: the units named on their record (cart, form, chat), even ones since sold.
async function lookedAt(leadId, wanted) {
  const notes = await rows(`SELECT notes FROM lead_activities WHERE lead_id = $1 AND kind = 'inbound'`, [leadId]);
  const skus = [...`${wanted || ''}\n${notes.map((n) => n.notes).join('\n')}`.matchAll(/\(([A-Z0-9]+(?:-[A-Z0-9]+)+)\)/g)].map((m) => m[1]);
  if (!skus.length) return [];
  return rows('SELECT sku, make, model, category, title, price::float8 AS price FROM products WHERE upper(sku) = ANY($1)', [skus]);
}

async function arrivals(now) {
  if (hourOf(now) < 8 || hourOf(now) >= 12 || !await claim('fs_arrivals', dayOf(now))) return 0;
  const avail = await stock();
  if (!avail.length) return 0;
  const seen = await getSetting(SEEN_KEY, null);
  const all = [...new Set([...(seen || []), ...avail.map((u) => String(u.id))])].slice(-6000);
  await setSetting(SEEN_KEY, all);
  if (!seen) return 0;                                   // first run is the baseline
  const had = new Set(seen);
  const fresh = avail.filter((u) => !had.has(String(u.id)));
  if (!fresh.length) return 0;
  const leads = await rows(
    `SELECT id, phone, email, contact_name, company, owner_email, wanted, wanted_category FROM leads
      WHERE wanted_category IS NOT NULL AND (stage = ANY($1) OR (stage = 'lost' AND lost_reason = 'no_stock'))
        AND created_at > $2::timestamptz - interval '90 days' ORDER BY id DESC LIMIT 200`, [OPEN_STAGES, now.toISOString()]);
  let n = 0;
  const lines = [];
  for (const l of leads) {
    const cats = CAT[l.wanted_category];
    if (!cats) continue;
    // Close in type, size and price to what they looked at. With nothing looked at, they have to have
    // named a price; a lead who only said "a fridge" is not matched to every fridge that arrives.
    const refs = await lookedAt(l.id, l.wanted);
    const budget = refs.length ? 0 : budgetOf(l.wanted);
    const close = (u) => (refs.length
      ? refs.some((r) => fits(r, { ...u, price: priceOf(u) }))
      : budget > 0 && cats.some((category) => fits({ category, title: l.wanted, price: budget }, { ...u, price: priceOf(u) }, { low: 0.6, high: 1 })));
    const hits = fresh.filter(close).slice(0, 3);
    if (!hits.length) continue;
    const who = l.contact_name || l.company || `lead ${l.id}`;
    const ok = await taskFor({ phone: l.phone, email: l.email, name: who, owner: l.owner_email, dueOn: dayOf(now),
      title: `New arrival for ${who}: ${hits.map((u) => u.id).join(', ')}`,
      note: `${l.wanted ? `They wanted: ${clean(l.wanted, 160)}\n` : ''}${hits.map((u) => `${label(u)} ${money(priceOf(u))}`).join('\n')}` });
    if (ok) { n++; lines.push(`${who} ${l.phone ? formatPhone(l.phone) : l.email || '(no number)'}: ${hits.map(label).join('; ')}`); }
    if (n >= 20) break;
  }
  if (lines.length) await postToTeam({ kind: 'sales', handoff: true, title: `New stock matches ${lines.length} waiting lead${lines.length === 1 ? '' : 's'}`, lines: lines.slice(0, 10) });
  return n;
}

// ---------------------------------------------------------------- 334 landlords and contractors
async function tradeUpdates(now) {
  const today = dayOf(now);
  if (!morning(now) || weekday(today) !== 1 || !await claim('fs_trade', today)) return 0;
  const list = await rows(
    `SELECT phone, email, contact_name AS name, company, owner_email AS owner FROM leads
      WHERE segment IN ('property_management','contractor','builder') AND stage <> 'lost' AND (phone_key IS NOT NULL OR email IS NOT NULL)
        AND COALESCE(last_activity_at, created_at) < $1::timestamptz - interval '14 days'
     UNION ALL
     SELECT phone_key, NULL, name, NULL, NULL FROM flow_sales_contacts WHERE kind IN ('landlord','client')
     LIMIT 60`, [now.toISOString()]);
  const fortnight = Math.floor(Date.parse(`${today}T12:00:00Z`) / (14 * 86400000));
  let n = 0;
  for (const c of list) {
    if (n >= 20) break;
    if (!await claim('fs_trade_one', `${phoneKey(c.phone || '') || c.email}:${fortnight}`)) continue;
    if (await taskFor({ phone: c.phone, email: c.email, name: c.name || c.company, owner: c.owner, dueOn: today,
      title: `Short update for ${c.name || c.company}`, note: 'Two lines: what is in now that suits them, and ask what is coming up.' })) n++;
  }
  return n;
}

export async function cronTick({ now = new Date() } = {}) {
  const out = {};
  if (!hasDb()) return out;
  const jobs = [['chase', SWITCH.chase, chase], ['photos', SWITCH.eveningPhotos, eveningPhotos], ['changed', SWITCH.changed, changed],
    ['expiring', SWITCH.expiring, expiring], ['cheaper', SWITCH.cheaper, cheaper], ['arrivals', SWITCH.arrivals, arrivals], ['trade', SWITCH.trade, tradeUpdates]];
  for (const [name, sw, fn] of jobs) {
    try { out[name] = await isOn(sw) ? await fn(now) : 'off'; } catch (e) { console.error(`flow-sales ${name}`, e.message); out[name] = 'failed'; }
  }
  return out;
}

// ---------------------------------------------------------------- reports
/** 340: what slow replies cost. An estimate from our own records, and it says which kind. */
export async function slowReplyCost({ now = new Date(), days = 7 } = {}) {
  const since = new Date(now.getTime() - days * 86400000).toISOString();
  const until = new Date(now.getTime() - 3600000).toISOString();
  const list = await rows(
    `SELECT (l.first_touch_at IS NULL OR l.first_touch_at > l.created_at + interval '1 hour') AS slow,
            EXISTS (SELECT 1 FROM orders o WHERE o.status <> 'cancelled' AND o.created_at >= l.created_at AND l.phone_key IS NOT NULL
                      AND right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) = right(l.phone_key, 10)) AS bought
       FROM leads l WHERE l.created_at > $1 AND l.created_at < $2 AND COALESCE(l.source,'') <> 'imported' AND l.side <> 'rs'
     UNION ALL
     SELECT NOT (COALESCE(t.done_at <= t.created_at + interval '1 hour', false) OR EXISTS (SELECT 1 FROM customer_activity a
                  WHERE a.customer_id = t.customer_id AND a.at > t.created_at AND a.at <= t.created_at + interval '1 hour'
                    AND a.kind <> 'system' AND coalesce(a.by_name,'') <> 'Phone receptionist')),
            EXISTS (SELECT 1 FROM orders o WHERE o.status <> 'cancelled' AND o.created_at >= t.created_at AND c.phone_key IS NOT NULL
                      AND right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) = right(c.phone_key, 10))
       FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = $3 AND t.title LIKE '%(phone lead)%' AND t.created_at > $1 AND t.created_at < $2`,
    [since, until, BY]);
  const [avg] = await rows(
    `SELECT COALESCE(avg(total), 0)::float8 AS v FROM orders WHERE status NOT IN ('cancelled','refunded','pending_payment')
       AND total > 0 AND created_at > $1::timestamptz - interval '90 days'`, [now.toISOString()]);
  const slow = list.filter((r) => r.slow), fast = list.filter((r) => !r.slow);
  const rate = (a) => (a.length ? a.filter((r) => r.bought).length / a.length : 0);
  const unbought = slow.filter((r) => !r.bought).length;
  const average = avg?.v || 0;
  const measured = slow.length >= 5 && fast.length >= 5;
  const lost = measured ? Math.round(slow.length * Math.max(0, rate(fast) - rate(slow)) * average) : null;
  return { leads: list.length, slow: slow.length, unbought, average: Math.round(average), lost,
    fastPct: Math.round(rate(fast) * 100), slowPct: Math.round(rate(slow) * 100), atStake: Math.round(unbought * average) };
}

function slowLines(c) {
  if (!c.slow) return [];
  return [`${c.slow} of ${c.leads} leads waited over an hour.`,
    c.lost == null ? `Too few to measure the loss. ${c.unbought} have not bought, worth about ${money(c.atStake)} if they all had (average sale ${money(c.average)}).`
      : `Replied fast: ${c.fastPct}% bought. Slow: ${c.slowPct}%. Estimated revenue lost: ${money(c.lost)}.`];
}

/** 335: asked about by phone, nobody has come to see it. Fix the photos or the price. */
export async function interestNoVisit({ now = new Date() } = {}) {
  const list = await rows(
    `WITH asked AS (
       SELECT upper(detail) AS sku, count(DISTINCT phone_key)::int AS people FROM receptionist_events
        WHERE kind='shop_sku' AND at > $1::timestamptz - interval '30 days' GROUP BY 1 HAVING count(DISTINCT phone_key) >= 2)
     SELECT a.sku, a.people, (SELECT count(*)::int FROM unit_photos p WHERE upper(p.sku) = a.sku) AS photos
       FROM asked a
      WHERE NOT EXISTS (SELECT 1 FROM customer_tasks t WHERE t.title LIKE 'Showroom visit%' AND position(a.sku in upper(t.title || coalesce(t.note,''))) > 0)
      ORDER BY a.people DESC LIMIT 40`, [now.toISOString()]);
  if (!list.length) return [];
  const avail = new Map((await stock()).map((u) => [String(u.id).toUpperCase(), u]));
  return list.filter((r) => avail.has(r.sku)).slice(0, 10).map((r) => ({ ...r, name: label(avail.get(r.sku)), price: priceOf(avail.get(r.sku)) }));
}

export async function reportSections({ now = new Date(), days = 7 } = {}) {
  const out = [];
  const add = async (title, fn) => {
    try { const lines = await fn(); if (lines.length) out.push({ title, lines }); } catch (e) { console.error('flow-sales report', e.message); }
  };
  await add('Revenue lost to slow replies', async () => slowLines(await slowReplyCost({ now, days: Math.max(days, 7) })));
  await add('Asked about, never visited (check photos and price)', async () =>
    (await interestNoVisit({ now })).map((u) => `${u.sku} ${u.name}: ${u.people} callers, ${money(u.price)}, ${u.photos} own photo${u.photos === 1 ? '' : 's'}`));
  await add('Competitor prices callers mentioned', async () =>
    (await rows(`SELECT detail FROM receptionist_events WHERE kind='fs_competitor' AND at > $1::timestamptz - ($2 || ' days')::interval ORDER BY id DESC LIMIT 15`, [now.toISOString(), String(days)]))
      .map((r) => { const [store, item, price] = r.detail.split('|'); return `${store}: ${item} at ${money(Number(price))}`; }));
  await add('Quotes expiring in the next 3 days', async () =>
    (await expiringQuotes({ now })).map((q) => `${q.number} ${q.name || q.email || ''}: ${money(q.total || 0)}, ${q.expires}`));
  return out;
}

// ---------------------------------------------------------------- the screen
export async function pageData(actor, { now = new Date() } = {}) {
  const me = String(actor?.email || '').toLowerCase();
  const calls = await rows(
    `SELECT t.id, t.title, t.owner_email, c.name, c.phone FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
      WHERE t.created_by = $1 AND t.done_at IS NULL AND t.title LIKE '%Call back%'
        AND ($2::boolean OR t.owner_email IS NULL OR lower(t.owner_email) = $3)
      ORDER BY (t.title LIKE 'URGENT%') DESC, t.id LIMIT 40`, [BY, !!actor?.admin, me]);
  const soft = (p, d) => p.catch((e) => { console.error('flow-sales page', e.message); return d; });
  const leads = (await soft(listLeads({ limit: 200 }, actor), [])).filter((l) => OPEN_STAGES.includes(l.stage)).slice(0, 40);
  return {
    admin: !!actor?.admin,
    free: (await freeReps(now)).includes(me),
    calls,
    leads: leads.map((l) => ({ id: l.id, name: l.contact_name || l.company || `Lead ${l.id}`, phone: l.phone })),
    reasons: LOST_REASONS,
    quotes: await soft(expiringQuotes({ now }), []),
    interest: await soft(interestNoVisit({ now }), []),
    slow: slowLines(await soft(slowReplyCost({ now }), { slow: 0 })),
    contacts: await rows('SELECT phone_key, name, kind, note FROM flow_sales_contacts ORDER BY kind, name LIMIT 200'),
    kinds: CONTACT_KINDS
  };
}

const fail = (error) => ({ ok: false, error });

export const ACTIONS = {
  sales_free: { who: 'staff', handler: async (body, actor) => {
    const marks = (await getSetting(FREE_KEY, null)) || {};
    const me = String(actor.email).toLowerCase();
    const now = new Date();
    for (const [k, v] of Object.entries(marks)) if (new Date(v) <= now) delete marks[k];
    if (body.free) marks[me] = new Date(now.getTime() + 60 * 60000).toISOString(); else delete marks[me];
    await setSetting(FREE_KEY, marks);
    return { ok: true, free: !!body.free };
  } },
  sales_lost_lead: { who: 'staff', handler: async (body, actor) => {
    if (!LOST_REASONS.some(([k]) => k === body.reason)) return fail('Pick a reason.');
    try { await setLeadStage(Number(body.id), 'lost', { lostReason: body.reason }, actor); } catch (e) { return fail(e.message); }
    return { ok: true };
  } },
  sales_lost_call: { who: 'staff', handler: async (body, actor) => {
    if (!LOST_REASONS.some(([k]) => k === body.reason)) return fail('Pick a reason.');
    const [t] = await rows(
      `SELECT t.id, c.phone_key FROM customer_tasks t JOIN customers c ON c.id = t.customer_id
        WHERE t.id = $1 AND t.created_by = $2 AND t.done_at IS NULL AND ($3::boolean OR t.owner_email IS NULL OR lower(t.owner_email) = $4)`,
      [Number(body.id), BY, !!actor.admin, String(actor.email).toLowerCase()]);
    if (!t) return fail('That one is already closed or not yours.');
    await query('INSERT INTO flow_sales_lost (task_id, phone_key, reason, by_email) VALUES ($1,$2,$3,$4) ON CONFLICT (task_id) DO NOTHING',
      [t.id, t.phone_key, body.reason, actor.email]);
    await completeTask(t.id, { by: actor.email, outcome: `lost: ${body.reason}` });
    return { ok: true };
  } },
  sales_called: { who: 'staff', handler: async (body, actor) => {
    const [t] = await rows(
      `SELECT id, customer_id FROM customer_tasks WHERE id = $1 AND created_by = $2 AND done_at IS NULL AND ($3::boolean OR owner_email IS NULL OR lower(owner_email) = $4)`,
      [Number(body.id), BY, !!actor.admin, String(actor.email).toLowerCase()]);
    if (!t) return fail('That one is already closed or not yours.');
    await logActivity({ customerId: t.customer_id, kind: 'call', byEmail: actor.email, byName: actor.name || actor.email, body: clean(body.note, 500) || 'Called them back.' });
    await completeTask(t.id, { by: actor.email, outcome: 'called' });
    return { ok: true };
  } },
  sales_contact_add: { who: 'staff', handler: async (body, actor) => {
    const phone = cleanPhone(body.phone), name = clean(body.name, 80);
    if (!phone || !name || !CONTACT_KINDS.includes(body.kind)) return fail('Name, phone and type are all needed.');
    await query(
      `INSERT INTO flow_sales_contacts (phone_key, name, kind, note, added_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (phone_key) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, note = EXCLUDED.note, added_by = EXCLUDED.added_by`,
      [phone, name, body.kind, clean(body.note, 200) || null, actor.email]);
    return { ok: true };
  } },
  sales_contact_remove: { who: 'staff', handler: async (body) => {
    await query('DELETE FROM flow_sales_contacts WHERE phone_key = $1', [String(body.phone || '')]);
    return { ok: true };
  } },
  sales_booking_rule: { who: 'admin', handler: async (body) => (await ownerCommand(body.text)) || fail('Try "no bookings after 4 today" or "bookings open".') }
};
