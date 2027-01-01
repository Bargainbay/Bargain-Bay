// Abandoned carts: who added a unit and did not buy, so staff can ring them.
//
// STAFF TO-DO LIST. Nothing in THIS file emails or texts a customer, and nothing
// here touches consent (lib/consent.js). Typing an email into checkout is not an
// express yes to marketing. The customer reminder sequence lives in
// lib/abandoned-cart-emails.js and goes through filterAudience.
//
// A cart is recorded only once the shopper is identifiable (signed in, or an
// email/phone typed on /checkout). Anonymous carts are never stored.
//
// Every read degrades OPEN to "nothing": a failed lookup must never break the
// dashboard or a checkout.
import { hasDb, query } from './db';
import { phoneKey, torontoToday } from './constants';
import { sendEmail, esc } from './email';
import { upsertCustomer } from './customers';
import { addTask, completeTask } from './crm';
import { getSetting, getSettingStrict, setSetting } from './settings';
import { imageFor } from './images';
import { warmModelPhotos } from './model-photos';

export const DEFAULT_QUIET_HOURS = 4;
// Past this a cart is history, not a lead.
export const MAX_AGE_DAYS = 14;
export const TASK_PREFIX = 'Abandoned cart';
// Carts staff have cleared ("spoken to"): { "<cart id>:<generation>": [skus it held then] }.
// A cleared cart stays off the list until something NEW goes into it. Kept in `settings`, not as a
// column, so it needs no migration; the browser rewrites `updated_at` on every page load, so a
// timestamp could not say whether anything had changed.
const HANDLED_KEY = 'abandoned_carts_handled';
const HANDLED_MAX = 500;
const handledKey = (c) => `${c.id}:${c.generation ?? 0}`;
const isHandled = (c, handled) => {
  const seen = handled?.[handledKey(c)];
  return Array.isArray(seen) && (c.skus || []).every((s) => seen.includes(s));
};

const clean = (v, max = 200) => {
  const s = String(v == null ? '' : v).trim().slice(0, max);
  return s || null;
};
const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

/**
 * Record the cart as the browser sees it. `skus: []` closes it.
 * Returns { stored: bool }. Never throws.
 */
export async function recordCart({ token, skus, email, phone, name, userId } = {}) {
  if (!hasDb()) return { stored: false };
  try {
    const tok = clean(token, 80);
    if (!tok || !/^[A-Za-z0-9_-]{8,80}$/.test(tok)) return { stored: false };
    const list = [...new Set((Array.isArray(skus) ? skus : []).filter((s) => typeof s === 'string' && s.length <= 80))].slice(0, 30);
    const mail = clean(email, 200)?.toLowerCase();
    const em = mail && validEmail(mail) ? mail : null;
    const key = phoneKey(phone);

    const { rows: existing } = await query(`SELECT id, closed_at, email, phone_key FROM cart_sessions WHERE token = $1`, [tok]);
    if (!em && !key && !existing.length) return { stored: false };   // anonymous: nothing to keep

    if (!existing.length) {
      if (!list.length) return { stored: false };
      await query(
        `INSERT INTO cart_sessions (token, email, phone, phone_key, name, user_id, skus)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (token) DO NOTHING`,
        [tok, em, clean(phone, 40), key, clean(name), Number(userId) || null, list]
      );
      return { stored: true };
    }
    if (!list.length) {
      await query(`UPDATE cart_sessions SET skus = '{}', closed_at = COALESCE(closed_at, now()), updated_at = now() WHERE token = $1`, [tok]);
      return { stored: true };
    }
    // Same browser, cart that was closed and is filling again → a NEW cart:
    // reset the clock and the follow-up marker so it can be raised afresh.
    await query(
      `UPDATE cart_sessions SET
          skus = $2,
          email = COALESCE($3, email), phone = COALESCE($4, phone), phone_key = COALESCE($5, phone_key),
          name = COALESCE($6, name), user_id = COALESCE($7, user_id),
          created_at = CASE WHEN closed_at IS NOT NULL THEN now() ELSE created_at END,
          tasked_at  = CASE WHEN closed_at IS NOT NULL THEN NULL ELSE tasked_at END,
          notified_at = CASE WHEN closed_at IS NOT NULL THEN NULL ELSE notified_at END,
          generation = CASE WHEN closed_at IS NOT NULL THEN generation + 1 ELSE generation END,
          closed_at = NULL,
          updated_at = now()
        WHERE token = $1`,
      [tok, list, em, clean(phone, 40), key, clean(name), Number(userId) || null]
    );
    return { stored: true };
  } catch (e) {
    console.error('recordCart failed (ignored):', e.message);
    return { stored: false };
  }
}

// The cart's owner has since bought something: an order for their email or
// phone placed after the cart began. Derived at read time so it holds however
// the order was placed (website, invoice, phone) and needs no hook in checkout.
const BOUGHT = `EXISTS (
  SELECT 1 FROM orders o
   WHERE o.status <> 'cancelled' AND o.created_at >= c.created_at
     AND ((c.email IS NOT NULL AND lower(o.email) = c.email)
       OR (c.phone_key IS NOT NULL AND o.phone IS NOT NULL
           AND right(regexp_replace(o.phone, '\\D', '', 'g'), 10) = right(c.phone_key, 10)))
)`;


const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);

/**
 * What we already know about the people holding these carts: a phone and name
 * from their account / customer record / past orders when the cart itself has
 * none, a link to their customer page, and whether they have bought before.
 * Every lookup soft-fails to nothing; the list must render without any of it.
 */
async function shopperDetails(carts) {
  const emails = [...new Set(carts.map((c) => c.email).filter(Boolean))];
  const keys = [...new Set(carts.map((c) => last10(c.phone)).filter((k) => k.length === 10))];
  const none = { name: null, phone: null, phoneFrom: null, customerId: null, history: { orders: 0, spent: 0, lastOrderAt: null } };
  const q = (sql, args) => query(sql, args).then((r) => r.rows).catch(() => []);
  const [users, custs, orders] = await Promise.all([
    emails.length ? q(`SELECT lower(email) AS email, name, phone FROM users WHERE lower(email) = ANY($1)`, [emails]) : [],
    q(`SELECT id, email, phone_key, name, phone FROM customers
        WHERE (email IS NOT NULL AND email = ANY($1)) OR (phone_key IS NOT NULL AND right(phone_key, 10) = ANY($2))`, [emails, keys]),
    q(`SELECT lower(o.email) AS email, right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) AS pk,
              o.name, o.phone, o.total, o.created_at
         FROM orders o
        WHERE o.status NOT IN ('cancelled','refunded')
          AND (lower(o.email) = ANY($1) OR right(regexp_replace(coalesce(o.phone,''), '\\D', '', 'g'), 10) = ANY($2))
        ORDER BY o.created_at DESC`, [emails, keys])
  ]);
  return (c) => {
    const k = last10(c.phone);
    const u = users.find((r) => r.email === c.email);
    const cu = custs.find((r) => (c.email && r.email === c.email) || (k.length === 10 && last10(r.phone_key) === k));
    const mine = orders.filter((o) => (c.email && o.email === c.email) || (k.length === 10 && o.pk === k));
    const withPhone = mine.find((o) => o.phone);
    const out = { ...none, history: { orders: mine.length, spent: Math.round(mine.reduce((a, o) => a + Number(o.total || 0), 0) * 100) / 100, lastOrderAt: mine[0]?.created_at || null } };
    out.customerId = cu?.id || null;
    out.name = u?.name || cu?.name || mine.find((o) => o.name)?.name || null;
    if (u?.phone) { out.phone = u.phone; out.phoneFrom = 'their account'; }
    else if (cu?.phone) { out.phone = cu.phone; out.phoneFrom = 'their customer record'; }
    else if (withPhone) { out.phone = withPhone.phone; out.phoneFrom = 'a past order'; }
    return out;
  };
}

/**
 * Open carts untouched for `hours`, newest first, with the state of each unit.
 * unit.state: available | sold | held | gone.
 */
export async function abandonedCarts({ hours = DEFAULT_QUIET_HOURS, limit = 100 } = {}) {
  if (!hasDb()) return [];
  const h = Math.min(Math.max(Number(hours) || DEFAULT_QUIET_HOURS, 0), 24 * MAX_AGE_DAYS);
  try {
    const { rows: found } = await query(
      `SELECT c.id, c.email, c.phone, c.name, c.skus, c.created_at, c.updated_at, c.tasked_at, c.customer_id, c.notified_at, c.generation,
              extract(epoch FROM (now() - c.updated_at)) / 3600.0 AS age_hours
         FROM cart_sessions c
        WHERE c.closed_at IS NULL AND cardinality(c.skus) > 0
          AND c.updated_at <= now() - ($1::numeric * interval '1 hour')
          AND c.updated_at >= now() - ($2::int * interval '1 day')
          AND NOT ${BOUGHT}
        ORDER BY c.updated_at DESC LIMIT $3`,
      [h, MAX_AGE_DAYS, Math.min(Math.max(Number(limit) || 100, 1), 300)]
    );
    const handled = found.length ? await getSetting(HANDLED_KEY, {}) : {};
    const carts = found.filter((c) => !isHandled(c, handled));
    if (!carts.length) return [];
    const all = [...new Set(carts.flatMap((c) => c.skus))];
    const { rows: prods } = await query(
      `SELECT p.sku, p.title, p.active, p.sold_at, p.make, p.model, p.category, p.condition,
              p.image_url AS image_url,
              COALESCE(cl.price, p.price) AS price
         FROM products p LEFT JOIN clearance cl ON cl.sku = p.sku AND cl.active
        WHERE p.sku = ANY($1)`, [all]
    ).catch(() => ({ rows: [] }));
    const { rows: gone } = await query(
      `SELECT DISTINCT oi.sku FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE oi.sku = ANY($1) AND o.status NOT IN ('cancelled','pending_payment','refunded')`, [all]
    ).catch(() => ({ rows: [] }));
    const { rows: held } = await query(
      `SELECT sku FROM reservations WHERE sku = ANY($1) AND expires_at > now()`, [all]
    ).catch(() => ({ rows: [] }));
    await warmModelPhotos().catch(() => {});
    const who = await shopperDetails(carts);
    const custIds = [...new Set(carts.map((c) => c.customer_id || who(c).customerId).filter(Boolean))];
    const { rows: owned } = custIds.length ? await query(
      `SELECT customer_id, owner_email FROM customer_tasks
        WHERE customer_id = ANY($1) AND done_at IS NULL AND owner_email IS NOT NULL AND title LIKE $2`,
      [custIds, `${TASK_PREFIX}%`]
    ).catch(() => ({ rows: [] })) : { rows: [] };
    const ownerOf = new Map(owned.map((r) => [r.customer_id, r.owner_email]));
    const byId = new Map(prods.map((p) => [p.sku, p]));
    const soldSet = new Set(gone.map((r) => r.sku));
    const heldSet = new Set(held.map((r) => r.sku));

    return carts.map((c) => {
      const units = c.skus.map((sku) => {
        const p = byId.get(sku);
        let state = 'available';
        if (soldSet.has(sku) || p?.sold_at) state = 'sold';
        else if (heldSet.has(sku)) state = 'held';
        else if (!p || !p.active) state = 'gone';
        let image = null;
        try { image = p ? imageFor({ id: sku, make: p.make, model: p.model, category: p.category, imageUrl: p.image_url }) : null; } catch { /* no picture */ }
        return { sku, title: p?.title || sku, price: p?.price == null ? null : Number(p.price), state, condition: p?.condition || null, image };
      });
      const open = units.filter((u) => u.state === 'available');
      const w = who(c);
      return {
        id: c.id, email: c.email, name: c.name || w.name, phone: c.phone || w.phone,
        // Where the contact details came from, so a rep knows a number found on
        // the account is not one the shopper typed into this cart.
        phoneFrom: c.phone ? 'cart' : (w.phone ? w.phoneFrom : null),
        customerId: c.customer_id || w.customerId, taskedAt: c.tasked_at,
        assignedTo: ownerOf.get(c.customer_id || w.customerId) || null,
        history: w.history,
        notifiedAt: c.notified_at, generation: c.generation, ageHours: Number(c.age_hours),
        updatedAt: c.updated_at,
        units,
        // What is still worth chasing: units nobody else has taken.
        availableCount: open.length,
        availableTotal: Math.round(open.reduce((a, u) => a + (u.price || 0), 0) * 100) / 100
      };
    });
  } catch (e) {
    console.error('abandonedCarts failed (treating as none):', e.message);
    return [];
  }
}

/**
 * Raise ONE unassigned CRM follow-up per customer who left a cart with
 * something still for sale. Deduped three ways: a cart is raised once
 * (tasked_at), a customer with an OPEN abandoned-cart task gets no second one
 * however many carts or devices they have, and a cart with nothing left to buy
 * raises nothing.
 */
export async function raiseAbandonedCartTasks({ hours = DEFAULT_QUIET_HOURS } = {}) {
  const out = { raised: 0, skipped: 0 };
  if (!hasDb()) return out;
  const carts = await abandonedCarts({ hours, limit: 300 });
  for (const c of carts) {
    try {
      if (c.taskedAt) { out.skipped++; continue; }
      if (!c.availableCount) {
        // Nothing to chase, but the cart still links to the person's page.
        if (!c.customerId) {
          const id = await upsertCustomer({ email: c.email, name: c.name, phone: c.phone });
          if (id) await query(`UPDATE cart_sessions SET customer_id = $2 WHERE id = $1`, [c.id, id]);
        }
        out.skipped++; continue;
      }
      const customerId = await upsertCustomer({ email: c.email, name: c.name, phone: c.phone });
      if (!customerId) { out.skipped++; continue; }
      const { rows: open } = await query(
        `SELECT 1 FROM customer_tasks WHERE customer_id = $1 AND done_at IS NULL AND title LIKE $2 LIMIT 1`,
        [customerId, `${TASK_PREFIX}%`]
      );
      if (!open.length) {
        const list = c.units.filter((u) => u.state === 'available').map((u) => `${u.title} (${u.sku})`).join('; ');
        await addTask({
          customerId,
          title: `${TASK_PREFIX}: ${c.availableCount} unit${c.availableCount === 1 ? '' : 's'}, $${c.availableTotal.toFixed(2)}`,
          note: `Left in their cart and did not check out: ${list}. Reach out by phone or personal email only — no automated messages.`,
          dueOn: null,
          ownerEmail: null,           // unassigned: My Day shows it to everyone
          createdBy: 'system:abandoned-cart'
        });
        out.raised++;
      } else out.skipped++;
      await query(`UPDATE cart_sessions SET tasked_at = now(), customer_id = $2 WHERE id = $1`, [c.id, customerId]);
    } catch (e) {
      console.error('abandoned cart task failed (continuing):', e.message);
    }
  }
  return out;
}

/**
 * Put one cart on a rep's to-do list (My Day), due today, and email the rep. ADMIN only (the route enforces it).
 * The customer's open abandoned-cart follow-up is MOVED to the rep rather than copied, so there is one task.
 */
export async function assignAbandonedCart({ id, rep, by } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  const owner = String(rep || '').trim().toLowerCase();
  if (!validEmail(owner)) throw new Error('Pick a sales rep.');
  const c = (await abandonedCarts({ hours: 0.001, limit: 300 })).find((x) => x.id === Number(id));
  if (!c) throw new Error('That cart is no longer on the list. Reload.');
  const customerId = c.customerId || await upsertCustomer({ email: c.email, name: c.name, phone: c.phone });
  if (!customerId) throw new Error('Could not file this person as a customer.');

  const list = c.units.filter((u) => u.state === 'available').map((u) => `${u.title} (${u.sku})`).join('; ');
  const { rows: moved } = await query(
    `UPDATE customer_tasks SET owner_email = $3, due_on = $4
      WHERE customer_id = $1 AND done_at IS NULL AND title LIKE $2 RETURNING id`,
    [customerId, `${TASK_PREFIX}%`, owner, torontoToday()]
  );
  if (!moved.length) {
    await addTask({
      customerId,
      title: `${TASK_PREFIX}: ${c.availableCount} unit${c.availableCount === 1 ? '' : 's'}, $${c.availableTotal.toFixed(2)}`,
      note: `Left in their cart and did not check out: ${list || 'nothing still for sale'}. Reach out by phone or personal email only — no automated messages.`,
      dueOn: torontoToday(), ownerEmail: owner, createdBy: by
    });
  }
  await query(`UPDATE cart_sessions SET tasked_at = COALESCE(tasked_at, now()), customer_id = $2 WHERE id = $1`, [c.id, customerId]);

  const who = c.name || c.email || c.phone;
  const mail = await sendEmail({ to: owner, subject: `To do: contact ${who} about their cart`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#2e2d2b"><p>A task was added to your list: contact <b>${esc(who)}</b>.</p>
      <p>Left in their cart: ${esc(list || 'nothing still for sale')}.</p><p>${[c.phone, c.email].filter(Boolean).map(esc).join(' · ')}</p></div>` }).catch(() => null);
  return { assignedTo: owner, emailed: !!mail?.ok };
}

/**
 * Staff have spoken to these shoppers: take their carts off the list and close the My Day follow-up.
 * Nothing is sent and nothing is deleted. Throws if it cannot record it, so the screen never says
 * "cleared" about a cart that will be back on the next load.
 */
export async function clearAbandonedCarts({ ids, by } = {}) {
  if (!hasDb()) throw new Error('Database not configured.');
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 300);
  if (!list.length) return { cleared: 0, tasksClosed: 0 };
  const { rows } = await query(
    `SELECT id, generation, skus, customer_id FROM cart_sessions WHERE id = ANY($1)`, [list]);
  if (!rows.length) return { cleared: 0, tasksClosed: 0 };

  const handled = { ...((await getSettingStrict(HANDLED_KEY, {})) || {}) };
  for (const c of rows) {
    const k = handledKey(c);
    handled[k] = [...new Set([...(handled[k] || []), ...(c.skus || [])])];
  }
  const keys = Object.keys(handled);
  for (const k of keys.slice(0, Math.max(0, keys.length - HANDLED_MAX))) delete handled[k];
  await setSetting(HANDLED_KEY, handled);

  // Marked as raised and reported, so neither the task sweep nor the staff email picks it up again.
  await query(
    `UPDATE cart_sessions SET tasked_at = COALESCE(tasked_at, now()), notified_at = COALESCE(notified_at, now())
      WHERE id = ANY($1)`, [rows.map((c) => c.id)]);

  let tasksClosed = 0;
  const customers = [...new Set(rows.map((c) => c.customer_id).filter(Boolean))];
  if (customers.length) {
    const { rows: open } = await query(
      `SELECT id FROM customer_tasks WHERE customer_id = ANY($1) AND done_at IS NULL AND title LIKE $2`,
      [customers, `${TASK_PREFIX}%`]);
    for (const t of open) {
      const r = await completeTask(t.id, { by, outcome: 'Spoken to' });
      if (r.ok) tasksClosed++;
    }
  }
  return { cleared: rows.length, tasksClosed };
}
