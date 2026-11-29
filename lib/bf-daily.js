// The daily Black Friday email. Switched on and off from /admin/campaigns; OFF until somebody does.
//
// A DESIGNED marketing email (owner, 2026-11-29): banner, product photos, prices, buttons, from
// lib/campaign-design.js. It was a plain letter written to chase Gmail's Primary tab; it landed in
// Promotions anyway and looked like a stock list. Do not turn it back into one. In Promotions it
// carries Gmail's deal markup so it shows a badge and pictures in the inbox list.
//
// The list is built from LIVE stock at send time, priced through decorate() (the shop's own prices):
// the first version read undecorated units and mailed pre-sale prices.
import { query } from './db';
import { getSetting, setSetting } from './settings';
import { getAvailable } from './inventory';
import { decorate } from './pricing';
import { isBfDeal, inSale, topOffPct, endOfTorontoDayMs } from './bf-hero';
import { pickEmailDeals, renderCampaignBody, promoAnnotations } from './campaign-design';
import { audience, sendEmailCampaign, campaignRecipients } from './campaigns';
import { torontoToday, money } from './constants';
import { SITE_URL } from './site';

export const BF_KEY = 'bf_daily';
export const BF_FIRST_DAY = '2026-11-26';
export const BF_LAST_DAY = '2026-11-30';
const PER_EMAIL = 7;   // one large feature and three rows of two

export async function getBfDaily() {
  const s = (await getSetting(BF_KEY, null)) || {};
  return {
    enabled: s.enabled === true,
    until: /^\d{4}-\d{2}-\d{2}$/.test(s.until || '') ? s.until : BF_LAST_DAY
  };
}

export async function saveBfDaily(input = {}) {
  const until = /^\d{4}-\d{2}-\d{2}$/.test(input.until || '') ? input.until : BF_LAST_DAY;
  const cfg = { enabled: input.enabled === true, until };
  await setSetting(BF_KEY, cfg);
  return cfg;
}

const dateWords = (day, opts) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA', { ...opts, timeZone: 'UTC' });

// Pure: DECORATED units (the shop's prices) and a day in, subject + designed email out.
// null when there is nothing real to advertise.
export function composeBfEmail(units, day, until = BF_LAST_DAY) {
  const pool = units.filter((u) => inSale(u) && isBfDeal(u));
  // A different slice each day, so five days are not five copies of one email.
  const rotate = Math.max(0, Math.round((Date.parse(day) - Date.parse(BF_FIRST_DAY)) / 86400000)) || 0;
  const deals = pickEmailDeals(pool, { count: PER_EMAIL, rotate });
  const pct = topOffPct(pool);
  if (!deals.length || !pct) return null;

  const last = day >= until;
  const subject = day === '2026-11-27' ? `Black Friday is today: up to ${pct}% off appliances`
    : last ? `Last day: up to ${pct}% off appliances`
      : `${dateWords(day, { weekday: 'long' })} deals: up to ${pct}% off appliances`;
  const url = `${SITE_URL}/black-friday`;
  const lead = deals[0];

  const html = renderCampaignBody({
    theme: 'bf',
    kicker: last ? 'Last day for these prices' : `Prices through ${dateWords(until, { weekday: 'long', month: 'long', day: 'numeric' })}`,
    headline: 'Black Friday deals',
    subhead: `Up to ${pct}% off retail`,
    deals,
    cta: { url, label: 'SEE ALL BLACK FRIDAY DEALS' },
    preheader: `${lead.name} ${money(lead.price)}${lead.saves ? `, save ${money(lead.saves)}` : ''}. Photos and prices inside.`
  });
  const ends = endOfTorontoDayMs(until);
  const head = promoAnnotations({
    deals, topPct: pct, url,
    endsAt: ends ? `${new Date(ends).toISOString().slice(0, 19)}+00:00` : null
  });
  return { subject, html, head, count: deals.length };
}

const shopUnits = async () => decorate(await getAvailable(), null);

export async function previewBfEmail(day = torontoToday()) {
  const d = day < BF_FIRST_DAY ? BF_FIRST_DAY : day;
  const { until } = await getBfDaily();
  return composeBfEmail(await shopUnits(), d, until);
}

/** The scheduled send. Safe to run twice: one claim per day, and nobody already sent to is sent again. */
export async function sendDailyBfEmail({ today = torontoToday() } = {}) {
  const cfg = await getBfDaily();
  if (!cfg.enabled) return { ok: true, skipped: 'switched off' };
  if (today < BF_FIRST_DAY || today > cfg.until) return { ok: true, skipped: 'outside the dates' };

  const email = composeBfEmail(await shopUnits(), today, cfg.until);
  if (!email) return { ok: true, skipped: 'nothing in stock to feature' };

  const claim = `bf_daily_sent:${today}`;
  const { rows } = await query(
    `INSERT INTO settings (key, value, updated_at) VALUES ($1, 'true'::jsonb, now()) ON CONFLICT (key) DO NOTHING RETURNING key`, [claim]);
  if (!rows.length) return { ok: true, skipped: 'already sent today' };

  const campaignKey = `bf-daily-${today}`;
  try {
    const done = (await campaignRecipients(campaignKey)).filter((r) => r.status === 'sent').map((r) => r.email);
    const result = await sendEmailCampaign({
      recipients: await audience('all'), subject: email.subject, html: email.html, head: email.head,
      segment: 'all', skip: done, campaignKey
    });
    const ok = !result.consentError && result.failed <= result.sent;
    if (!ok) await query('DELETE FROM settings WHERE key = $1', [claim]);
    return { ok, error: result.consentError || (ok ? null : `${result.failed} failed`), sent: result.sent, failed: result.failed };
  } catch (e) {
    await query('DELETE FROM settings WHERE key = $1', [claim]).catch(() => {});
    throw e;
  }
}
