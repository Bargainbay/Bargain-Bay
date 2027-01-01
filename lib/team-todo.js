// The Posts board is a live to-do list, not a history (owner, 2026-12-30): finished work drops off.
//
// An item is a whole post, or ONE LINE of a post that lists several leads. It goes when somebody presses Done, or
// by itself when the system can see that person has been called back since the post went up.
//
// Lines are never edited: a finished line is a `done:<n>` row in team_post_acks, and a post with nothing left is
// marked deleted like any removed message.
import { query } from './db';
import { phonesIn } from './crm-rules';
import { formatPhone } from './constants';
import { leadBrief, PROMPT_TITLE } from './lead-brief';

const LIST = /not called|^New stock matches/i;
// Only these close by themselves. Calling somebody does not finish a hold, an address change or a service case.
const CALL_BACK = /not called|^Phone message|^New phone lead|^Delivery call-back|^Call back|^URGENT: .*chasing|^Phone leads/i;

const linesOf = (body) => String(body || '').split('\n').map((l) => l.trim()).filter(Boolean);
const ten = (c) => `right(regexp_replace(coalesce(${c},''), '\\D', '', 'g'), 10)`;
const yes = (sql, params) => query(sql, params).then((r) => r.rows.length > 0).catch((e) => { console.error('team todo check', e.message); return false; });

/** Has somebody rung (or finished with) this number since then? */
const phoneHandled = (digits, since) => yes(
  `SELECT 1 FROM leads l JOIN lead_activities a ON a.lead_id = l.id
    WHERE ${ten('l.phone')} = $1 AND a.occurred_at > $2 AND a.by_name IS DISTINCT FROM 'Phone receptionist'
      AND (a.kind = 'call' OR a.outcome IS NOT NULL)
   UNION ALL
   SELECT 1 FROM leads l WHERE ${ten('l.phone')} = $1 AND l.stage IN ('won','lost') AND l.updated_at > $2
   UNION ALL
   SELECT 1 FROM customers c JOIN customer_tasks t ON t.customer_id = c.id
    WHERE ${ten('c.phone')} = $1 AND t.done_at > $2 AND t.title !~ '${PROMPT_TITLE}'
   UNION ALL
   SELECT 1 FROM customers c JOIN customer_activity a ON a.customer_id = c.id
    WHERE ${ten('c.phone')} = $1 AND a.kind = 'call' AND a.at > $2 AND a.by_name IS DISTINCT FROM 'Phone receptionist'
   LIMIT 1`, [digits, since]);

/** A list line carries only a name ("Neeta - with nobody"). Every number we hold under that name. */
async function namePhones(name) {
  const r = await query(
    `SELECT phone FROM leads WHERE lower(trim(COALESCE(contact_name, company, ''))) = $1
     UNION SELECT phone_key FROM flow_lead_items WHERE lower(trim(name)) = $1`, [name.toLowerCase()]).catch(() => ({ rows: [] }));
  return r.rows.flatMap((x) => phonesIn(String(x.phone || '')));
}

async function handled(text, since, isLine) {
  let phones = phonesIn(text);
  if (!phones.length && isLine) {
    const name = text.split(' - ')[0].trim();
    if (!name || name === 'No name') return false;
    phones = [...new Set(await namePhones(name))];
    // A name alone: two people can share one, so any of them being rung is as much as can be known.
    for (const p of phones) if (await phoneHandled(p, since)) return true;
    return false;
  }
  if (!phones.length) return false;
  for (const p of phones) if (!(await phoneHandled(p, since))) return false;
  return true;
}

const retire = (id, by) => query('UPDATE team_messages SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL', [id, by]);

/** A line posted without a number gets it added on screen, when we hold exactly one under that name. */
async function withNumber(text) {
  const name = text.split(' - ')[0].trim();
  if (phonesIn(text).length || !name || name === 'No name') return text;
  const held = [...new Set(await namePhones(name))];
  return held.length === 1 ? `${name} ${formatPhone(held[0])}${text.slice(text.indexOf(name) + name.length)}` : text;
}

/** Post rows in, the ones still to do out. A list post comes back with `items`: the lines left. */
export async function openTodos(rows) {
  if (!rows.length) return [];
  const { rows: ticks } = await query(
    `SELECT message_id, member_key FROM team_post_acks WHERE message_id = ANY($1) AND member_key LIKE 'done:%'`,
    [rows.map((r) => r.id)]);
  const ticked = new Set(ticks.map((t) => `${t.message_id}|${t.member_key}`));
  const out = [];
  for (const r of rows) {
    const isList = LIST.test(r.title || '') && linesOf(r.body).length > 0;
    const auto = CALL_BACK.test(r.title || '');
    if (!isList) {
      if (auto && await handled(`${r.title}\n${r.body}`, r.created_at, false)) await retire(r.id, 'Done (auto)').catch(() => {});
      else out.push(r);
      continue;
    }
    const items = [];
    for (const [i, text] of linesOf(r.body).entries()) {
      if (ticked.has(`${r.id}|done:${i}`)) continue;
      if (auto && await handled(text, r.created_at, true)) continue;
      if (!auto) { items.push({ line: i, text }); continue; }
      const shown = await withNumber(text);
      // A brief only when the line names one number: two would leave the rep guessing whose it is.
      const phones = phonesIn(shown);
      const note = phones.length === 1 ? await leadBrief(phones[0]) : '';
      items.push({ line: i, text: shown, ...(note ? { note } : {}) });
    }
    if (items.length) out.push({ ...r, items });
    else await retire(r.id, 'Done (auto)').catch(() => {});
  }
  return out;
}

/** Somebody pressed Done on a post, or on one line of it. */
export async function tickDone(row, line, who) {
  const lines = linesOf(row.body);
  if (line === undefined || line === null || !LIST.test(row.title || '')) return retire(row.id, who);
  const i = Number(line);
  if (!Number.isInteger(i) || i < 0 || i >= lines.length) return null;
  await query(
    `INSERT INTO team_post_acks (message_id, member_key, member_name) VALUES ($1,$2,$3)
     ON CONFLICT (message_id, member_key) DO NOTHING`, [row.id, `done:${i}`, who]);
  const { rows: [n] } = await query(`SELECT count(*)::int AS n FROM team_post_acks WHERE message_id = $1 AND member_key LIKE 'done:%'`, [row.id]);
  return n.n >= lines.length ? retire(row.id, who) : null;
}
