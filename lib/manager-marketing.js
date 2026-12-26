// Marketing, inside the Manager: what was spent, what came of it, and the posts
// waiting for his yes.
//
// Approving a post here records HIS decision. It publishes nothing and spends
// nothing: publishing is still done by a person or the marketing team, and only
// for approved items.
import { metaConfigured } from './meta-ads';
import { query, hasDb } from './db';
import { getSetting, setSetting } from './settings';
import { SALE } from './analytics';
import { leadSourceLabel, torontoToday, SERVICE_EMAIL } from './constants';

const TZ = `AT TIME ZONE 'America/Toronto'`;
const money = (v) => Math.round(Number(v) || 0);

export async function marketingReport({ days = 7 } = {}) {
  const n = Math.min(90, Math.max(1, Math.round(Number(days) || 7)));
  const today = torontoToday();
  const blind = [];
  const read = async (label, sql, params) => {
    try { return (await query(sql, params)).rows; } catch { blind.push(label); return null; }
  };
  const IN = (d) => `${d} > $1::date - $2::int AND ${d} <= $1::date`;
  const PREV = (d) => `${d} > $1::date - $2::int * 2 AND ${d} <= $1::date - $2::int`;
  const spend = await read('ad spend',
    `SELECT channel, brand, COALESCE(sum(amount) FILTER (WHERE ${IN('spent_on')}),0)::float AS now,
            COALESCE(sum(amount) FILTER (WHERE ${PREV('spent_on')}),0)::float AS before
       FROM ad_spend WHERE spent_on > $1::date - $2::int * 2 GROUP BY 1,2 ORDER BY 3 DESC`, [today, n]);
  const last = await read('the last spend date', 'SELECT max(spent_on)::text AS d FROM ad_spend', []);
  const created = `(created_at ${TZ})::date`;
  const leads = await read('leads',
    `SELECT COALESCE(NULLIF(utm_source,''), NULLIF(source,''), 'not recorded') AS source,
            count(*) FILTER (WHERE ${IN(created)})::int AS now, count(*) FILTER (WHERE ${PREV(created)})::int AS before
       FROM leads WHERE ${created} > $1::date - $2::int * 2 GROUP BY 1 ORDER BY 2 DESC`, [today, n]);
  const sold = `(o.created_at ${TZ})::date`;
  const sales = await read('sales by source',
    `SELECT o.lead_source AS source, count(*)::int AS orders, COALESCE(sum(o.total - COALESCE(o.hst,0) - COALESCE(o.vendor_subtotal,0)),0)::float AS revenue
       FROM orders o WHERE ${SALE('o')} AND ${IN(sold)} GROUP BY 1 ORDER BY 3 DESC`, [today, n]);
  const metaSpend = (spend || []).filter((r) => /meta|facebook|instagram/i.test(r.channel)).reduce((a, r) => a + r.now, 0);
  const metaLeads = (leads || []).filter((r) => /meta|facebook|instagram/i.test(r.source)).reduce((a, r) => a + r.now, 0);
  return {
    days: n,
    spend: spend && spend.map((r) => ({ channel: r.channel, business: r.brand || 'not tagged', spent: money(r.now), daysBefore: money(r.before) })),
    spendRecordedUpTo: last?.[0]?.d || null,
    leads: leads && leads.map((r) => ({ source: r.source, leads: r.now, daysBefore: r.before })),
    sales: sales && sales.map((r) => ({ source: leadSourceLabel(r.source) || r.source || 'Not recorded', orders: r.orders, revenuePreTax: money(r.revenue) })),
    metaCostPerLead: metaSpend > 0 && metaLeads > 0 ? Math.round((metaSpend / metaLeads) * 100) / 100 : null,
    notRead: blind,
    spendFeed: metaConfigured()
      ? 'Facebook and Instagram spend syncs every night. Google spend is not synced here; it is in the morning report.'
      : 'Facebook ad spend is NOT connected to the website (its access key was never added), and Google spend is not synced here. Nothing is broken: take this week\'s spend from the morning report below and say how old it is.',
    dailyReport: await marketingSnapshot(),
    caveats: ['The daily report is what the platforms said, read by a person-less browser run each morning; say how old it is.', 'Workshop leads are on the RS Solutions board and are not counted here.', 'Spend is only what has been recorded or synced; say how recent it is.']
  };
}

export async function ensurePostSchema() {
  if (!hasDb()) return;
  await query(`
    CREATE TABLE IF NOT EXISTS marketing_posts (
      id serial PRIMARY KEY, ref text UNIQUE, brand text NOT NULL, channel text NOT NULL, title text NOT NULL,
      caption text, image_url text, planned_for text, status text NOT NULL DEFAULT 'pending', note text,
      decided_by text, decided_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    )`);
}
export const POST_STATUSES = ['pending', 'approved', 'rejected', 'changes', 'published'];

export async function listPosts({ status = null, limit = 40 } = {}) {
  await ensurePostSchema();
  const { rows } = await query(
    `SELECT id, ref, brand, channel, title, caption, image_url, planned_for, status, note, decided_by, decided_at FROM marketing_posts
      WHERE ($1::text IS NULL OR status = $1) ORDER BY (status = 'pending') DESC, id DESC LIMIT $2`,
    [POST_STATUSES.includes(status) ? status : null, Math.min(100, Math.max(1, Number(limit) || 40))]);
  return rows;
}

const cut = (v, n) => String(v ?? '').trim().slice(0, n);
// New drafts only. A ref already here is left alone, so a decision is never reset.
export async function addPosts(items = []) {
  await ensurePostSchema();
  let added = 0;
  for (const p of items.slice(0, 50)) {
    if (!cut(p.title, 200) || !cut(p.brand, 40) || !cut(p.channel, 60)) continue;
    const { rows } = await query(
      `INSERT INTO marketing_posts (ref, brand, channel, title, caption, image_url, planned_for) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (ref) DO NOTHING RETURNING id`,
      [cut(p.ref, 60) || null, cut(p.brand, 40), cut(p.channel, 60), cut(p.title, 200), cut(p.caption, 3000) || null,
        /^https:\/\//.test(p.image_url || '') ? cut(p.image_url, 500) : null, cut(p.planned_for, 60) || null]);
    if (rows.length) added += 1;
  }
  return { added };
}

export async function decidePost(id, { decision, note = null, by } = {}) {
  const status = { approve: 'approved', reject: 'rejected', changes: 'changes', published: 'published' }[decision];
  if (!status) return { error: 'Approve, reject or ask for changes?' };
  await ensurePostSchema();
  const from = status === 'published' ? ['approved'] : ['pending', 'changes', 'approved', 'rejected'];
  const { rows } = await query(
    `UPDATE marketing_posts SET status = $2, note = COALESCE($3, note), decided_by = $4, decided_at = now()
      WHERE id = $1 AND status = ANY($5::text[]) RETURNING id, title, status`,
    [Number(id), status, note ? cut(note, 500) : null, by || null, from]);
  return rows[0] ? { ok: true, ...rows[0] } : { error: 'There is no post with that number that can take that decision.' };
}

// The morning marketing report (Google Ads, Search Console, GA4, TikTok, YouTube, Clarity,
// Instagram) is read in a browser by the daily marketing task, because the server has no
// logins to those accounts. It leaves a copy here so the Manager can talk about it. It is
// ALWAYS spoken of as that report, as of its date: a platform's own counts, one day old.
const SNAP_KEY = 'manager_marketing_snapshot';
export async function saveMarketingSnapshot({ text, covers = null, by = 'marketing report', at = null } = {}) {
  const t = String(text || '').replace(/\s+\n/g, '\n').trim();
  if (t.length < 200) return { error: 'That is too short to be the report.' };
  await setSetting(SNAP_KEY, { at: at || new Date().toISOString(), covers: covers ? String(covers).slice(0, 80) : null, by: String(by).slice(0, 60), text: t.slice(0, 14000) });
  return { ok: true, chars: Math.min(t.length, 14000) };
}
// The report is also emailed to the office, and reading that needs no admin sign-in: when the
// copy here is old (the hand-off is often stopped by the two-step code), take it from the mail.
// SENT mail only, so nobody outside can plant text in the Manager's notes.
const plainText = (s) => String(s || '')
  .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
  .replace(/<\/(p|div|li|tr|h\d|table|ol|ul)>|<br\s*\/?>/gi, '\n')
  .replace(/<\/t[dh]>/gi, ' | ')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n\s*\n+/g, '\n').trim();

export async function snapshotFromEmail(have, { mail = null, now = new Date() } = {}) {
  const m = mail || await import('./gmail');
  if (!mail && !m.gmailConfigured()) return null;
  const inbox = process.env.MARKETING_REPORT_INBOX || SERVICE_EMAIL;
  const { emails } = await m.listSubjects(inbox, { query: 'in:sent subject:"Marketing Report" newer_than:3d', max: 10 });
  const newest = emails
    .filter((e) => /^Marketing Report \d{4}-\d{2}-\d{2}/.test(e.subject) && e.internalDate && e.internalDate <= now.getTime())
    .sort((a, b) => b.internalDate - a.internalDate)[0];
  if (!newest || (have?.at && Date.parse(have.at) >= newest.internalDate)) return null;
  const { body } = await m.readEmail(inbox, newest.id, { max: 80000 });
  const saved = await saveMarketingSnapshot({
    text: plainText(body), covers: newest.subject.match(/\d{4}-\d{2}-\d{2}/)[0], by: 'report email', at: new Date(newest.internalDate).toISOString()
  });
  return saved.ok ? getSetting(SNAP_KEY, null) : null;
}

// The top actions only, for the morning meeting.
export function doTheseFirst(text) {
  const t = String(text || '');
  const from = t.search(/do these first/i);
  if (from < 0) return t.slice(0, 1500);
  const rest = t.slice(from);
  const end = rest.search(/\n\s*(2\.\s+[A-Z][^\n]{0,60}(numbers|results|worked|channels|bargain bay|rs solutions)|what worked|what is wasting)/i);
  return rest.slice(0, end > 0 ? Math.min(end, 2500) : 2500).trim();
}

let lastMailLook = 0;
export async function marketingSnapshot() {
  let s = await getSetting(SNAP_KEY, null).catch(() => null);
  if ((!s?.at || Date.now() - Date.parse(s.at) > 12 * 3600_000) && Date.now() - lastMailLook > 10 * 60_000) {
    lastMailLook = Date.now();
    s = (await snapshotFromEmail(s).catch(() => null)) || s;
  }
  if (!s?.text) return null;
  return { ...s, hoursOld: Math.round((Date.now() - Date.parse(s.at)) / 3600_000) };
}
