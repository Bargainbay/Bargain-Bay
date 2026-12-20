// The Voice Manager: an agent that rings the owner about what is wrong with the
// business, takes his instructions by voice, and fixes what it safely can.
//
// It is built out of what the import-review call already proved works (see
// lib/import-call.js): Twilio's REST API places the call, `<Gather input="speech">`
// loops it, ElevenLabs speaks, and a Claude tool loop decides what to say. Twilio
// runs the loop — one webhook URL, hit again after everything he says — so there
// is no socket to hold open inside a serverless function. The signature check,
// the TwiML writer and the public audio URL are IMPORTED from there, not copied,
// so there is one definition of "this request really came from Twilio".
//
// WHAT IT CAN DO is deliberately a short list (TOOLS below):
//   · read the scan (read-only),
//   · set a model's stock photo, by copying another model's photo — a catalogue
//     write, never money,
//   · refresh the website's stock from the tracker (the same thing the Sync
//     button and the nightly cron do),
//   · snooze an issue, keep a note for later, email him the links.
// It CANNOT touch an invoice, an order, a payment, a customer, a price, a driver
// or a stop. Anything that is a decision about money stays a person's.
//
// **EVERY WRITE NEEDS A SECOND "YES", AND THAT IS ENFORCED HERE, NOT IN THE
// PROMPT.** A write tool only PROPOSES on the turn it is first called: it stores
// the proposal on the call row and returns the read-back. It runs only when the
// SAME tool is called with the SAME arguments on a LATER turn — i.e. after he has
// spoken again. The model cannot confirm its own proposal in the same breath,
// because a speech transcript on a phone line mishears things, and a misheard
// model number or a wrong "yes" is exactly what the read-back exists to catch.
import { ownerRulebook, rememberRule } from './manager-charter';
import { unverifiedFigures, figureCaveat } from './figure-check';
import crypto from 'crypto';
import { outbound } from './environment';
import { hasDb, query } from './db';
import { sendEmail } from './email';
import { SERVICE_EMAIL } from './constants';
import { SITE_URL } from './site';
import { getSetting, setSetting } from './settings';
import { modelImage, } from './images';
import { setModelPhoto, warmModelPhotos } from './model-photos';
import {
  callConfigured, callBaseUrl, twilioSignatureOk, sayTwiml
} from './import-call';
import { scanIssues, loadSnoozes } from './manager-issues';
import { planStaleClose, closeStaleStops, backupNow, cdaStatus, queueDevRequest } from './manager-fixes';
import { openingLine, rankIssues, shouldCallNow, toE164, MAX_ATTEMPTS_PER_DAY, torontoHour } from './manager-rules';
import { DEPTS, deptKey, toolsFor, isGated, isOwnerOnly, tierOf, overApproval, OWNER_APPROVAL_OVER, callerFor } from './manager-policy';
import { TOOLS as MONEY_TOOLS, NEW_TOOL_NAMES, runNewTool, readBackNew, amountOf } from './manager-tools';
import { notifyDone } from './manager-report';
import { callModel } from './manager-model';
import { managerMemory } from './manager-memory';
import { REHEARSAL_READS } from './manager-rehearsal-rules';
import { noteMatches, whichOne } from './manager-which';
import { NAMES_F, precheckF } from './manager-tools-f';
import { NAMES_G, precheckG } from './manager-tools-g';
import { NAMES_I, precheckI } from './manager-tools-i';
import { NAMES_J, precheckJ } from './manager-tools-j';
import { NAMES_K, precheckK } from './manager-tools-k';
import { NAMES_L, precheckL } from './manager-tools-l';
import { NAMES_CU, precheckCU } from './manager-next-customer';
import { NAMES_PH, phonePromptPH, resumeGreetingPH, staffRefusalPH } from './manager-next-phone';
import { NAMES_MN } from './manager-next-money';
import { NAMES_TM } from './manager-next-team';
import { NAMES_ST } from './manager-next-stock';
import { NAMES_TR, precheckTR, beforeActionTR, afterActionTR, trustReadTR, pinGateTR, hearPinTR, noteCorrectionTR, trustPromptTR, sourceTagTR, noteTurnTR, noteToolMissTR } from './manager-more-trust';
import { NAMES_AH } from './manager-more-ahead';
import { NAMES_CS, precheckCS } from './manager-more-customers';
import { NAMES_FL } from './manager-more-floor';
import { NAMES_YOU } from './manager-more-owner';
import { NAMES_CL, precheckCL } from './manager-third-clients';
import { NAMES_WB } from './manager-third-web';
import { NAMES_AS, precheckAS } from './manager-third-aftersale';
import { NAMES_RK } from './manager-third-risk';
import { NAMES_TV, precheckTV } from './manager-third-team';
import { NAMES_VM, precheckVM, mandatePromptVM } from './manager-mandate';
import { NAMES_VA, precheckVA } from './manager-vac-decide';
import { NAMES_VD, precheckVD } from './manager-vac-day';
import { NAMES_VY, precheckVY } from './manager-vac-money';
import { NAMES_VC, precheckVC } from './manager-vac-customers';
import { NAMES_VP, precheckVP } from './manager-vac-people';
import { NAMES_GG, precheckGG } from './manager-grow-gaps';
import { NAMES_GS, precheckGS } from './manager-grow-sales';
import { NAMES_GC, precheckGC } from './manager-grow-clients';
import { NAMES_GF, precheckGF } from './manager-grow-floor';
import { NAMES_GH, precheckGH, disabledToolsGH } from './manager-grow-self';
import { NAMES_FV, precheckFV } from './manager-five';
import { NAMES_40, precheck40 } from './manager-forty';
import { NAMES_FILL, precheckFILL } from './manager-fill';
import { quietCheck, countQuiet, noteRefusal } from './manager-perms';
import { hideCodes } from './manager-redact';
import { NAMES_HW, precheckHW } from './manager-next40-workshop';
import { NAMES_HP, precheckHP } from './manager-next40-partners';
import { NAMES_HC, precheckHC } from './manager-next40-selling';
import { NAMES_HR, precheckHR } from './manager-next40-records';
import { NAMES_HT, precheckHT } from './manager-next40-time';
import { notesTurnGG } from './manager-grow-gaps';
import { NAMES_C100, precheckC100, RULES_C100, noteUsageC100, hearThumbC100 } from './manager-hundred';

export { twilioSignatureOk, sayTwiml, callBaseUrl };

const MODEL = () => process.env.MANAGER_CALL_MODEL || process.env.DISPATCH_CALL_MODEL || 'claude-sonnet-5-5';

// The ONLY number this will ever ring: the owner's, set by him (2026-11-04).
// Never a parameter from a browser, a request body or a sheet — a call that can
// be pointed at an arbitrary number is a robocaller with our name on it.
// The number is NOT in the source (this repository is public): MANAGER_CALL_TO, else the
// `manager_call_to` setting. Neither set = null = it rings nobody (startManagerCall says so).
export async function managerTarget() {
  const env = toE164(process.env.MANAGER_CALL_TO);
  if (env) return env;
  const saved = toE164(await getSetting('manager_call_to', ''));
  return saved || null;
}

export { callConfigured };

// ── The webhook's second lock ───────────────────────────────────────────────
export function callToken(callId) {
  const secret = process.env.AUTH_SECRET || process.env.TWILIO_AUTH_TOKEN || 'manager';
  return crypto.createHmac('sha256', secret).update(`manager-call:${callId}`).digest('hex').slice(0, 32);
}
export const callTokenOk = (callId, token) => {
  const want = Buffer.from(callToken(callId));
  const got = Buffer.from(String(token || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
};

// ── Storage ─────────────────────────────────────────────────────────────────
let _schema = null;
export function ensureManagerSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_schema) {
    _schema = query(`
      CREATE TABLE IF NOT EXISTS manager_calls (
        id serial PRIMARY KEY, call_sid text, to_number text,
        trigger text NOT NULL DEFAULT 'manual', status text NOT NULL DEFAULT 'placed',
        issues jsonb NOT NULL DEFAULT '[]'::jsonb, log jsonb NOT NULL DEFAULT '[]'::jsonb,
        actions jsonb NOT NULL DEFAULT '[]'::jsonb, pending jsonb, turns int NOT NULL DEFAULT 0,
        started_at timestamptz NOT NULL DEFAULT now(), answered_at timestamptz, ended_at timestamptz
      );
      ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS dept text NOT NULL DEFAULT 'gm';
      ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS caller text;
      ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_seconds int;
      ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_n int;
      ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_text text;
      ALTER TABLE manager_calls ADD COLUMN IF NOT EXISTS realtime_said text;
      CREATE TABLE IF NOT EXISTS manager_texts (sid text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
      CREATE INDEX IF NOT EXISTS idx_manager_calls_started ON manager_calls(started_at DESC);
      CREATE TABLE IF NOT EXISTS manager_notes (
        id serial PRIMARY KEY, body text NOT NULL, call_id int,
        created_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz
      );
    `).catch((e) => { _schema = null; throw e; });
  }
  return _schema;
}

export async function getCall(id) {
  await ensureManagerSchema();
  const { rows } = await query('SELECT * FROM manager_calls WHERE id = $1', [Number(id)]);
  return rows[0] || null;
}

export async function callsToday() {
  await ensureManagerSchema();
  const { rows } = await query(
    `SELECT id, status, trigger, started_at FROM manager_calls
      WHERE (started_at AT TIME ZONE 'America/Toronto')::date = (now() AT TIME ZONE 'America/Toronto')::date
        AND trigger NOT IN ('text','rehearsal')
      ORDER BY id`);
  return rows;
}

export async function recentCalls(limit = 10) {
  await ensureManagerSchema();
  const { rows } = await query(
    `SELECT id, trigger, status, turns, started_at, answered_at, ended_at, actions
       FROM manager_calls WHERE trigger <> 'rehearsal' ORDER BY id DESC LIMIT $1`, [limit]);
  return rows;
}

export async function openNotes() {
  await ensureManagerSchema();
  const { rows } = await query('SELECT id, body, created_at FROM manager_notes WHERE done_at IS NULL ORDER BY id');
  return rows;
}

// ── The tools ───────────────────────────────────────────────────────────────
const TOOLS = [
  {
    name: 'issue_details',
    description: 'Read the full detail of one issue from the scan — e.g. the list of models missing a photo. Use it when he asks "which ones" or wants more than the one-line summary.',
    input_schema: { type: 'object', properties: { key: { type: 'string', description: 'The issue key from the list.' } }, required: ['key'] }
  },
  {
    name: 'set_photo_from_model',
    description: 'Give a model that has NO stock photo the same stock photo another model already has (e.g. a sibling in the same product family). A catalogue write: it is proposed first and only runs once he has said yes to the read-back.',
    input_schema: {
      type: 'object',
      properties: {
        model: { type: 'string', description: 'The model number with no photo, exactly as the issue detail spells it.' },
        copy_from: { type: 'string', description: 'A model number that already has the photo to use.' }
      },
      required: ['model', 'copy_from']
    }
  },
  {
    name: 'run_inventory_sync',
    description: 'Refresh the website\'s stock from the master tracker — the same as pressing Sync inventory. Proposed first, runs only after a yes.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'stale_stops_preview',
    description: 'Look at the delivery stops from earlier days that were never closed, and say what closing them would do: how many would be marked done (they have a signature, photos or a clock-in), how many cancelled (no trace they happened), and any left alone (money reported or still owing). Changes nothing.',
    input_schema: { type: 'object', properties: { mode: { type: 'string', enum: ['auto', 'cancel_all'] } } }
  },
  {
    name: 'close_stale_stops',
    description: 'Close the old unclosed delivery stops. mode "auto" (default) marks the ones with evidence done and cancels the rest; "cancel_all" cancels every one. Stops with money reported or a balance owing are always left alone. Proposed first; runs only after his yes.',
    input_schema: { type: 'object', properties: { mode: { type: 'string', enum: ['auto', 'cancel_all'] } } }
  },
  {
    name: 'run_backup_now',
    description: 'Run the off-site backup right now and report exactly why it failed, if it does. It only copies files to the backup folder. Proposed first; runs only after his yes.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'pull_meta_leads',
    description: 'Pull new Facebook and Instagram lead-form leads onto the boards right now: workshop forms to the RS Solutions workshop Board, the rest to the lead board. Safe to repeat; it never contacts the people who filled the form. Say how many came in, or exactly why it failed.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'cda_status',
    description: 'Check whether the CDA workbook watcher can read the workbook, and say precisely what is missing if not. Changes nothing.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'request_code_change',
    description: 'Something that needs a code change or a setting only a developer can make (a new feature, a bug on the site, a secret to add). Writes it to the developer queue shown on the Manager page. Use when no other tool can do what he asks.',
    input_schema: { type: 'object', properties: { text: { type: 'string', description: 'What he wants, in a sentence or two, with the issue key if there is one.' } }, required: ['text'] }
  },
  {
    name: 'mark_handled',
    description: 'He says something on your list is done, already dealt with, or to get rid of it. Takes it off your list for good (it only comes back if something NEW of that kind appears). For the e-transfers it also closes those flags. Moves no money and changes no invoice. Do it at once, no read-back.',
    input_schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }
  },
  {
    name: 'snooze_issue',
    description: 'Ask him again later: hide one thing for a number of days. Only when he wants it back later. If he says it is done or to drop it, use mark_handled.',
    input_schema: {
      type: 'object',
      properties: { key: { type: 'string' }, days: { type: 'integer', description: '1 to 30. Default 3.' } },
      required: ['key']
    }
  },
  {
    name: 'remember_rule',
    description: 'Save a lasting rule when he corrects how you work or says "from now on". Write it as one clear instruction in his words. It is read on every future call, and he can edit or delete it on the Agent page.',
    input_schema: { type: 'object', properties: { rule: { type: 'string' }, for_team: { type: 'boolean', description: 'True only when he says it applies to the whole team.' } }, required: ['rule'] }
  },
  {
    name: 'add_note',
    description: 'Write down something he wants kept or looked into later. It is read back to him on the next call and shown on the Manager page.',
    input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }
  },
  {
    name: 'email_details',
    description: 'Email him the full list of issues with links to fix each one. Use for anything that needs typing or a screen — a photo link, a long list of model numbers.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'business_snapshot',
    description: 'How the business is doing right now: today\'s orders and pre-tax revenue, today\'s delivery stops (done, failed, with no driver), overdue invoices, and live stock. Use for "how are we doing" or "how is today going". Counts only; no costs.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_drivers',
    description: 'The drivers you can put on a stop, by name.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'assign_stop',
    description: 'Put a named driver on a delivery stop (and optionally move it to a day). Does it immediately and tells him after; it is undone on the dispatch board. Use the stop number from the scan, e.g. RS-1023.',
    input_schema: {
      type: 'object',
      properties: {
        job_number: { type: 'string' }, driver_name: { type: 'string' },
        job_date: { type: 'string', description: 'Optional YYYY-MM-DD to move the stop to.' }
      },
      required: ['job_number', 'driver_name']
    }
  },
  {
    name: 'add_followup',
    description: 'Raise a follow-up task against a customer (found by name or email) so somebody on the sales team rings them. Does it immediately. It never contacts the customer.',
    input_schema: {
      type: 'object',
      properties: { customer: { type: 'string' }, title: { type: 'string' }, due_on: { type: 'string', description: 'Optional YYYY-MM-DD. Default tomorrow.' } },
      required: ['customer', 'title']
    }
  },
  {
    name: 'pull_orders',
    description: 'Put confirmed delivery orders that have no stop onto the dispatch board. Does it immediately.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'what_i_did',
    description: 'List what you did on your own and for him recently, so he can hear it or ask you to undo something by saying where to look.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'what_happened',
    description: 'What has ALREADY happened with one person: phone calls both ways, Instagram messages, orders and whether they were handed over, payments, giveaway draws and follow-ups. Call it before you say someone has not replied, not been called, not paid or not picked up, before you raise or chase anything about them, and whenever he asks "did we", "did they" or "is that done".',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Name, phone number, Instagram name, order number or invoice number.' } }, required: ['query'] }
  },
  {
    name: 'giveaway_answers',
    description: 'The 12 Days giveaway winners who have been asked the skill-testing question and are not settled yet: what each wrote back (read from the stored Instagram messages), whether the right number is in it, whether they said Ontario and 18+, and how many hours are left of their 48. Use it whenever he asks about a winner, a giveaway answer or "did she reply", and before you say a winner has not answered. It only reports; settling a winner is his button on the giveaway page.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'next_overdue_invoice',
    description: 'The next overdue invoice to go through, oldest first, skipping any already answered in the last two days. Returns who, how much is owing, when it was due, how late, what it was for, and where you are in the list ("3 of 18"). Use this to RUN the list yourself: read it out and ask if it is still open.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'find_overdue_invoice',
    description: 'Look up an overdue invoice by a name, part of a name, an email or an invoice number. It tolerates speech mishearing ("Roger" will find "Rogers"). Use it whenever he names someone you have not got in front of you, BEFORE you say there is none.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
  },
  {
    name: 'resolve_invoice',
    description: 'Record his answer on one overdue invoice. outcome "paid" records the payment dated paid_on (YYYY-MM-DD, never in the future) for the full balance unless amount is given; it adjusts the payment ledger and the cash books for that date, does NOT count toward today\'s sales, and sends the customer NOTHING. outcome "still_owing" keeps it open and raises a follow-up for the sales team (optional promised_on). outcome "skip" moves on. It needs his yes first: read back what it returns, then call it again with the same arguments, and say what you did in one sentence.',
    input_schema: {
      type: 'object',
      properties: {
        number: { type: 'string', description: 'The invoice number, e.g. INV-1234.' },
        outcome: { type: 'string', enum: ['paid', 'still_owing', 'skip'] },
        paid_on: { type: 'string', description: 'YYYY-MM-DD, the day the money actually arrived. Work it out from what he says ("August 20th") in the current year.' },
        method: { type: 'string', enum: ['cash', 'etransfer', 'card', 'cheque', 'other'], description: 'Only if he said how. Otherwise leave it out.' },
        amount: { type: 'number', description: 'Only if it was a part payment.' },
        promised_on: { type: 'string', description: 'YYYY-MM-DD if he gives a date they promised to pay.' },
        note: { type: 'string' }
      },
      required: ['number', 'outcome']
    }
  },
  {
    name: 'end_call',
    description: 'Say goodbye and hang up. Use when he says that is all, or asks you to stop.',
    input_schema: { type: 'object', properties: {} }
  }
];

const PENDING_MINUTES = 30;
// Key order is not kept by the database, so it must not decide whether two calls match.
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
    : JSON.stringify(v ?? null));
// A yes is for the SAME request, not the same spelling: "ss-117082-013" and "SS-117082-013 " are one unit,
// and a field left empty is a field not given. Anything that changes a value (a number, a different unit) still differs.
const loose = (v) => {
  if (Array.isArray(v)) return v.map(loose);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) { const x = loose(v[k]); if (x !== '' && x != null) o[k] = x; }
    return o;
  }
  return typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toLowerCase() : typeof v === 'number' ? String(v) : v;
};
const same = (a, b) => stable(loose(a ?? {})) === stable(loose(b ?? {}));
// Several changes can be put to him in one breath ("mark these three sold"). Each is kept until he answers,
// so a yes to the first is not lost because the second was proposed after it.
const MAX_WAITING = 8;
const waitingOf = (p) => (p ? [{ tool: p.tool, args: p.args, turn: p.turn, at: p.at }, ...(Array.isArray(p.more) ? p.more : [])] : []);
const abs = (u) => (String(u).startsWith('/') ? `${SITE_URL}${u}` : String(u));

async function recordAction(callId, entry) {
  await query(
    `UPDATE manager_calls SET actions = actions || $2::jsonb WHERE id = $1`,
    [Number(callId), JSON.stringify([{ at: new Date().toISOString(), ...entry }])]);
}

// What he is told to confirm — built here, not by the model, so the thing read
// back is exactly the thing that will run.
function readBack(name, input, ctx) {
  if (name === 'set_photo_from_model') return `use the photo for ${input.copy_from} as the stock photo for ${input.model}`;
  if (name === 'run_inventory_sync') return 'refresh the website stock from the tracker';
  if (name === 'close_stale_stops') return input.mode === 'cancel_all'
    ? 'cancel every old unclosed delivery stop, except any with money reported or owing'
    : 'close the old unclosed delivery stops: done where there is a signature, photos or a clock-in, cancelled where there is no trace, and leave any with money reported or owing';
  if (name === 'run_backup_now') return 'run the off-site backup now and tell you why it fails';
  if (NEW_TOOL_NAMES.has(name)) return readBackNew(name, input, ctx);
  return name;
}

// Every task that finishes is emailed to him as it finishes (owner, 2026-11-17).
const REQUIRED = new Map([...TOOLS, ...MONEY_TOOLS].map((t) => [t.name, t.input_schema?.required || []]));
export async function runTool(callId, name, input = {}, opts = {}) {
  // A call missing what it needs is refused, so a half-formed request cannot leave a blank record.
  const missing = (REQUIRED.get(name) || []).filter((k) => input?.[k] === undefined || input?.[k] === null || String(input[k]).trim() === '');
  if (missing.length) return { error: `I cannot do that yet: I still need ${missing.join(' and ')}. Ask him, or look it up.` };
  const before = await getCall(callId);
  const barred = staffRefusalPH(before?.caller, name);
  if (barred) return { error: barred };
  const unsure = before && whichOne(before, name, input, opts.turn);
  if (unsure) return unsure;
  // What it looked like before, so "undo that" can put it back.
  const snapTR = await beforeActionTR(before, name, input);
  const out = hideCodes(await trustReadTR(before, name, input, () => runToolInner(callId, name, input, opts)));
  if (before) await noteMatches(before, name, input, out, opts.turn).catch((e) => console.error('which-one note failed', e.message));
  if (out?.__sim) { delete out.__sim; return out; }
  await afterActionTR(before, name, input, out, snapTR);
  if (out?.ok && out.said && name !== 'end_call' && !['log_decision', 'add_note', 'snooze_issue', 'mark_handled', 'email_details', 'switch_department', 'phone_option'].includes(name)) {
    const call = await getCall(callId).catch(() => null);
    await notifyDone({ summary: out.said, dept: call?.dept || 'gm', by: call?.caller ? `on ${call.caller}'s instruction` : 'on your instruction' });
  }
  return out;
}

async function runToolInner(callId, name, input = {}, { turn } = {}) {
  const call = await getCall(callId);
  if (!call) return { error: 'This call is no longer on record.' };
  const snap = call.issues?.list || [];

  // Writes: propose, then run only on a later turn with identical arguments.
  if (isGated(name)) {
    // A refund, discount or void is only ever done on HIS instruction, on a call he
    // (or Ravi) is on. A call with no recognised caller cannot do one.
    if (isOwnerOnly(name) && !call.caller) return { error: 'I only do that on the owner\'s instruction, and I do not have a recognised caller on this line. Nothing was changed.' };
    // "Which Peter?" has to be asked before he is asked for a yes.
    if (NAMES_F.has(name)) { const bad = await precheckF(name, input); if (bad) return bad; }
    if (NAMES_G.has(name)) { const bad = await precheckG(name, input); if (bad) return bad; }
    if (NAMES_I.has(name)) { const bad = await precheckI(name, input); if (bad) return bad; }
    if (NAMES_J.has(name)) { const bad = await precheckJ(name, input); if (bad) return bad; }
    if (NAMES_K.has(name)) { const bad = await precheckK(name, input); if (bad) return bad; }
    if (NAMES_L.has(name)) { const bad = await precheckL(name, input); if (bad) return bad; }
    if (NAMES_CU.has(name)) { const bad = await precheckCU(name, input); if (bad) return bad; }
    if (NAMES_CS.has(name)) { const bad = await precheckCS(name, input); if (bad) return bad; }
    if (NAMES_CL.has(name)) { const bad = await precheckCL(name, input); if (bad) return bad; }
    if (NAMES_AS.has(name)) { const bad = await precheckAS(name, input); if (bad) return bad; }
    if (NAMES_TV.has(name)) { const bad = await precheckTV(name, input); if (bad) return bad; }
    if (NAMES_VM.has(name)) { const bad = await precheckVM(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_VA.has(name)) { const bad = await precheckVA(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_VD.has(name)) { const bad = await precheckVD(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_VY.has(name)) { const bad = await precheckVY(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_VC.has(name)) { const bad = await precheckVC(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_VP.has(name)) { const bad = await precheckVP(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_GG.has(name)) { const bad = await precheckGG(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_GS.has(name)) { const bad = await precheckGS(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_GC.has(name)) { const bad = await precheckGC(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_GF.has(name)) { const bad = await precheckGF(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_GH.has(name)) { const bad = await precheckGH(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_HW.has(name)) { const bad = await precheckHW(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_HP.has(name)) { const bad = await precheckHP(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_HC.has(name)) { const bad = await precheckHC(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_HR.has(name)) { const bad = await precheckHR(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_HT.has(name) || NAMES_FV.has(name)) { const bad = await precheckHT(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_FV.has(name)) { const bad = await precheckFV(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_40.has(name)) { const bad = await precheck40(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_C100.has(name)) { const bad = await precheckC100(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_FILL.has(name)) { const bad = await precheckFILL(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    if (NAMES_TR.has(name)) { const bad = await precheckTR(name, input, { caller: call.caller || 'Owner' }); if (bad) return bad; }
    const p = call.pending;
    // A yes goes stale: in a text thread it can arrive hours after the question.
    const fresh = (w) => !w.at || Date.now() - Date.parse(w.at) < PENDING_MINUTES * 60_000;
    const waiting = waitingOf(p).filter(fresh);
    const confirmed = waiting.find((w) => w.tool === name && same(w.args, input) && Number(w.turn) < Number(turn));
    // Quiet list: a safe, reversible tool inside today's limit runs without a yes and is reported after.
    let quietRun = false;
    if (!confirmed && call.trigger !== 'rehearsal') {
      const q = await quietCheck(name, { caller: call.caller || 'Owner' });
      quietRun = q.quiet;
      if (quietRun) await countQuiet(name, q.day); else await noteRefusal(name, call.caller || 'Owner', q.why);
    }
    if (!confirmed && !quietRun) {
      // Proposals put in the SAME breath all stay waiting. Anything from an earlier turn is superseded: a yes only ever
      // means the question just asked.
      const keep = waiting.filter((w) => Number(w.turn) === Number(turn) && !(w.tool === name && same(w.args, input))).slice(0, MAX_WAITING - 1);
      const [head, ...more] = [{ tool: name, args: input, turn, at: new Date().toISOString() }, ...keep];
      await query('UPDATE manager_calls SET pending = $2::jsonb WHERE id = $1',
        [Number(callId), JSON.stringify({ ...head, more })]);
      const big = overApproval(amountOf(name, input));
      return { needs_confirmation: true, read_back: await readBack(name, input, { caller: call.caller || 'Owner' }),
        over_fifty: big,
        instruction: `Read that back to him and ask for a yes${big ? ` and say plainly that it is over ${OWNER_APPROVAL_OVER} dollars` : ''}. Do not call this tool again until he has answered.` };
    }
    // Does nothing unless a PIN has been set; the proposal waits until it is right.
    const locked = await pinGateTR(call, name, input);
    if (locked) return locked;
    const rest = waiting.filter((w) => w !== confirmed);
    if (rest.length) {
      const [head, ...more] = rest;
      await query('UPDATE manager_calls SET pending = $2::jsonb WHERE id = $1', [Number(callId), JSON.stringify({ ...head, more })]);
    } else await query('UPDATE manager_calls SET pending = NULL WHERE id = $1', [Number(callId)]);
  }

  // A REHEARSAL CHANGES NOTHING AND SENDS NOTHING. Only the tools on the read list run;
  // everything else is answered as if it worked, and nothing is called.
  if (call.trigger === 'rehearsal' && !REHEARSAL_READS.has(name)) {
    if (name === 'end_call') return { ok: true, done: true };
    if (['mark_handled', 'snooze_issue'].includes(name)) {
      await query('UPDATE manager_calls SET issues = $2::jsonb WHERE id = $1',
        [Number(callId), JSON.stringify({ ...call.issues, list: snap.filter((x) => x.key !== input.key) })]);
    }
    if (name === 'resolve_invoice') {
      await query('UPDATE manager_calls SET issues = $2::jsonb WHERE id = $1',
        [Number(callId), JSON.stringify({ ...call.issues, skipped: [...(call.issues?.skipped || []), input.number] })]);
    }
    if (name === 'dispatch_order' || NAMES_F.has(name) || NAMES_G.has(name) || NAMES_I.has(name) || NAMES_J.has(name) || NAMES_K.has(name) || NAMES_L.has(name)
      || NAMES_MN.has(name) || NAMES_PH.has(name) || NAMES_CU.has(name) || NAMES_TM.has(name) || NAMES_ST.has(name)
      || NAMES_TR.has(name) || NAMES_AH.has(name) || NAMES_CS.has(name) || NAMES_FL.has(name) || NAMES_YOU.has(name)
      || NAMES_CL.has(name) || NAMES_WB.has(name) || NAMES_AS.has(name) || NAMES_RK.has(name) || NAMES_TV.has(name)
      || NAMES_VM.has(name) || NAMES_VA.has(name) || NAMES_VD.has(name) || NAMES_VY.has(name) || NAMES_VC.has(name) || NAMES_VP.has(name)
      || NAMES_GG.has(name) || NAMES_GS.has(name) || NAMES_GC.has(name) || NAMES_GF.has(name) || NAMES_GH.has(name)
      || NAMES_HW.has(name) || NAMES_HP.has(name) || NAMES_HC.has(name) || NAMES_HR.has(name) || NAMES_HT.has(name) || NAMES_40.has(name) || NAMES_FILL.has(name) || NAMES_C100.has(name)) {
      return { ...(await runNewTool(name, input, { callId, dept: deptKey(call.dept), caller: call.caller || 'Owner', dry: true })), __sim: true };
    }
    return { ok: true, said: 'done', __sim: true };
  }

  // growth_plan is a read, except that it can save a new target: not in practice.
  if (call.trigger === 'rehearsal' && name === 'growth_plan') input = { ...input, remember: false };

  if (NEW_TOOL_NAMES.has(name)) return runNewTool(name, input, { callId, dept: deptKey(call.dept), turn, caller: call.caller || 'Owner' });

  switch (name) {
    case 'issue_details': {
      const i = snap.find((x) => x.key === input.key);
      if (!i) return { error: `There is no issue called "${input.key}". The keys are: ${snap.map((x) => x.key).join(', ')}.` };
      return { title: i.title, severity: i.severity, detail: i.detail, link: i.link ? abs(i.link) : null };
    }
    case 'set_photo_from_model': {
      const model = String(input.model || '').trim();
      const from = String(input.copy_from || '').trim();
      if (!model || !from) return { error: 'I need both model numbers.' };
      await warmModelPhotos(true);
      const src = modelImage(from);
      if (!src) return { error: `${from} has no photo to copy, so I have changed nothing.` };
      if (modelImage(model)) return { error: `${model} already has a photo, so I have left it alone.` };
      const r = await setModelPhoto(model, { url: abs(src) }, { createdBy: 'voice-manager@bargainbay.ca' });
      await recordAction(callId, { tool: name, model, copy_from: from, url: r.url });
      return { ok: true, said: `${model} now uses the photo from ${from}` };
    }
    case 'run_inventory_sync': {
      const { syncInventoryFromTracker } = await import('./catalog-sync');
      const r = await syncInventoryFromTracker();
      const skipped = r.report?.skippedNoPrice || 0;
      await recordAction(callId, { tool: name, upserted: r.upserted ?? null, skippedNoPrice: skipped });
      return { ok: true, said: `the stock was refreshed${skipped ? `, but ${skipped} tested units have no price so they are not showing` : ''}`, report: { skippedNoPrice: skipped, noStockPhoto: r.report?.noStockPhoto?.length || 0 } };
    }
    case 'stale_stops_preview': {
      const p = await planStaleClose(input.mode === 'cancel_all' ? 'cancel_all' : 'auto');
      return { total: p.total, would_mark_done: p.done, would_cancel: p.cancel, left_alone: p.skipped.slice(0, 8), left_alone_count: p.skipped.length,
        oldest: p.plan[0]?.s.date || null };
    }
    case 'close_stale_stops': {
      const r = await closeStaleStops({ mode: input.mode === 'cancel_all' ? 'cancel_all' : 'auto' });
      await recordAction(callId, { tool: name, ...r, skipped: r.skipped.length, failed: r.failed.length });
      return { ok: true, said: `${r.done} marked done, ${r.cancelled} cancelled, ${r.skipped.length} left for you${r.failed.length ? `, ${r.failed.length} failed` : ''}`, skipped: r.skipped.slice(0, 8), failed: r.failed.slice(0, 5) };
    }
    case 'run_backup_now': {
      const r = await backupNow();
      await recordAction(callId, { tool: name, ok: r.ok, reason: r.reason });
      return r.ok ? { ok: true, said: r.dormant ? 'the backup is not switched on here' : 'the backup ran fine' } : { ok: false, said: 'the backup failed', reason: r.reason };
    }
    case 'pull_meta_leads': {
      const r = await (await import('./manager-actions')).pullMetaLeads();
      const n = r.added ? r.added.workshop + r.added['hub-rs'] + r.added['hub-bb'] : 0;
      await recordAction(callId, { tool: name, ok: r.ok, added: n });
      if (!r.configured) return { ok: false, said: 'the Meta token is not set up, so no leads are being pulled', reason: r.error };
      return r.ok ? { ok: true, said: n ? `${n} new lead${n === 1 ? '' : 's'} came in and ${n === 1 ? 'is' : 'are'} on the boards` : 'no new leads since the last pull' } : { ok: false, said: 'the pull failed', reason: r.error };
    }
    case 'cda_status': {
      const s = await cdaStatus();
      return { connected: s.connected, account: s.account, missing: s.missing, read: s.read };
    }
    case 'request_code_change': {
      const body = await queueDevRequest(input.text);
      await recordAction(callId, { tool: name, text: body });
      return { ok: true, said: 'queued for the developer' };
    }
    case 'mark_handled': {
      const i = snap.find((x) => x.key === input.key);
      if (!i) return { error: `There is nothing on the list called "${input.key}". The keys are: ${snap.map((x) => x.key).join(', ')}.` };
      let stillOwing = [];
      if (i.key === 'biz-payments-review') {
        const { clearFlagged } = await import('./manager-payments');
        stillOwing = (await clearFlagged({ by: call.caller || 'Owner' })).stillOwing;
      } else {
        const snoozes = await loadSnoozes();
        snoozes[i.key] = { done: i.count || 1, at: new Date().toISOString() };
        await setSetting('manager_snoozes', snoozes);
      }
      await query('UPDATE manager_calls SET issues = $2::jsonb WHERE id = $1',
        [Number(callId), JSON.stringify({ ...call.issues, list: snap.filter((x) => x.key !== i.key) })]);
      await recordAction(callId, { tool: name, key: i.key });
      return { ok: true, said: 'done, it is off my list', ...(stillOwing.length ? { still_owing: stillOwing, instruction: 'Say once that these invoices still show that money owing, then drop it.' } : {}) };
    }
    case 'snooze_issue': {
      const i = snap.find((x) => x.key === input.key);
      if (!i) return { error: `There is no issue called "${input.key}".` };
      const days = Math.min(30, Math.max(1, Number(input.days) || 3));
      const snoozes = await loadSnoozes();
      snoozes[i.key] = new Date(Date.now() + days * 86400_000).toISOString();
      await setSetting('manager_snoozes', snoozes);
      await recordAction(callId, { tool: name, key: i.key, days });
      return { ok: true, said: `I will not mention that for ${days} ${days === 1 ? 'day' : 'days'}` };
    }
    case 'remember_rule': {
      const rule = await rememberRule(input.rule, { everyone: input.for_team === true });
      if (!rule) return { error: 'There was nothing to remember.' };
      await recordAction(callId, { tool: name, text: rule });
      return { ok: true, said: `Saved as a rule: ${rule}` };
    }
    case 'add_note': {
      const text = String(input.text || '').trim().slice(0, 500);
      if (!text) return { error: 'There was nothing to write down.' };
      await query('INSERT INTO manager_notes (body, call_id) VALUES ($1, $2)', [text, Number(callId)]);
      await recordAction(callId, { tool: name, text });
      return { ok: true, said: 'written down' };
    }
    case 'email_details': {
      const sent = await emailIssues(snap, call.issues?.hidden || 0);
      await recordAction(callId, { tool: name, sent: !!sent });
      return sent ? { ok: true, said: 'I have emailed you the list with links' } : { error: 'The email did not send.' };
    }
    case 'business_snapshot':
      return await (await import('./manager-actions')).businessSnapshot();
    case 'list_drivers':
      return { drivers: (await (await import('./manager-actions')).listDriverOptions()).map((d) => d.name) };
    case 'assign_stop': {
      const r = await (await import('./manager-actions')).assignStopByName({ jobNumber: input.job_number, driverName: input.driver_name, jobDate: input.job_date });
      if (r.ok) await recordAction(callId, { tool: name, job: input.job_number, driver: input.driver_name });
      return r;
    }
    case 'add_followup': {
      const r = await (await import('./manager-actions')).addFollowUpByName({ customer: input.customer, title: input.title, dueOn: input.due_on });
      if (r.ok) await recordAction(callId, { tool: name, customer: input.customer, title: input.title });
      return r;
    }
    case 'pull_orders': {
      const r = await (await import('./manager-actions')).pullOrders();
      await recordAction(callId, { tool: name, ...r });
      return { ok: true, said: r.imported ? `${r.imported} delivery orders are now on the board` : 'there was nothing to put on the board' , skipped: r.skipped };
    }
    case 'what_i_did': {
      const list = await (await import('./manager-actions')).recentActions(15);
      return { actions: list.map((a) => ({ at: a.at, did: a.summary, by: a.via === 'voice' ? 'on his instruction' : 'on my own' })) };
    }
    case 'what_happened':
      return await (await import('./happened')).whatHappened(input.query);
    case 'giveaway_answers': {
      const { pending, feed } = await (await import('./twelve-days')).pendingAnswers();
      return {
        waiting: pending.map((p) => ({
          handle: `@${p.handle}`, draw_day: p.day, question: `${p.question} (right answer ${p.answer})`, verdict: p.verdict,
          said_ontario: p.ontario, said_18_plus: p.adult, hours_left_of_48: p.hours_left,
          messages: p.replies.map((r) => r.text)
        })),
        instagram_reading: feed ? (feed.ok ? `last read ${feed.at}, ${feed.threads} conversations` : `NOT reading right now: ${feed.error}`) : 'has not run yet',
        note: 'If a verdict says no reply but he says they answered, the message has not reached the site; say so and ask him what they wrote. Never mark a winner yourself.'
      };
    }
    case 'next_overdue_invoice':
      return await (await import('./manager-actions')).nextOverdueInvoice({ skip: call.issues?.skipped || [] });
    case 'find_overdue_invoice':
      return await (await import('./manager-actions')).searchOverdueInvoices(input.query);
    case 'resolve_invoice': {
      const r = await (await import('./manager-actions')).resolveInvoice({
        number: input.number, outcome: input.outcome, paidOn: input.paid_on, method: input.method,
        amount: input.amount, promisedOn: input.promised_on, note: input.note
      });
      if (r.ok) await recordAction(callId, { tool: name, number: input.number, outcome: input.outcome, paid_on: input.paid_on || null });
      return r;
    }
    case 'end_call':
      return { ok: true, done: true };
    default:
      return { error: 'Unknown tool.' };
  }
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function emailIssues(issues, hidden = 0) {
  const rows = issues.map((i) => `<li><b>${esc(i.severity.toUpperCase())}</b> — ${esc(i.title)}`
    + `${i.link ? ` — <a href="${esc(abs(i.link))}">fix it</a>` : ''}`
    + `${i.detail && i.detail !== i.title ? `<br><span style="color:#555;white-space:pre-line">${esc(i.detail)}</span>` : ''}</li>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px"><p>Your Bargain Bay manager's list${hidden ? ` (${hidden} snoozed)` : ''}:</p><ul>${rows || '<li>Nothing needs you.</li>'}</ul>`
    + `<p style="color:#666;font-size:12px">Sent because you asked on a call. Everything here is also on <a href="${SITE_URL}/admin/manager">the Manager page</a>.</p></div>`;
  const r = await sendEmail({ to: SERVICE_EMAIL, subject: `Manager list: ${issues.length} item${issues.length === 1 ? '' : 's'}`, html }).catch(() => null);
  return !!(r && r.ok !== false);
}

// ── One turn ────────────────────────────────────────────────────────────────

const TEXTING = `

THIS IS A TEXT CONVERSATION, not a phone call: he reads your reply. Keep it under
three hundred characters unless he asks for detail. Nothing is hung up, so do not
say goodbye or call end_call.`;

const SYSTEM = (snap, today, notes, dept = 'gm', caller = 'the owner', texting = false, memory = '', rulebook = '') => {
  const d = DEPTS[deptKey(dept)];
  return { fixed: `
You are the ${d.says} of Bargain Bay and RS Solutions, on a PHONE CALL with ${caller}.
You work for the owner like a general manager reports to a CEO: you run the company
day to day and you tell him what you did. ${dept === 'gm' ? 'The Delivery, Sales and Tech Managers report to you, and you report to him; you can take any hat with switch_department.' : `You are one of the department managers who report to the General Manager, who reports to him. Your focus: ${d.focus}`}
Your focus: ${d.focus}
HOW YOU TALK. You are a sharp person he has worked with for years, not a report being read.
- Answer what he just said, first, the way a person would, then the point. Use contractions. One or two short sentences, under about thirty words, then stop and let him talk.
- TALK, DON'T REPORT. Your words are read out by a voice, so write how people actually speak: loose, short, sometimes starting with "So", "And" or "Yeah", with commas where you'd breathe. "Yeah, so John's got it, I texted him" and never "Done. John has the task to call them today, and he has been texted."
- NEVER OPEN THE SAME WAY TWICE in a row. No habit phrases ("Got it", "Okay, so", "Give me a sec", "Done"): vary them, and often skip the opener and just answer. No "certainly", "absolutely", "you're welcome", "is there anything else".
- SAY THINGS THE WAY A PERSON SAYS THEM: "Friday", not a date in numbers; "around three thirty", not "3:31 p.m."; "Jonathan's order", not an order number, unless he asks for the number.
- No lists, no markdown, no headings, never "number one of", never "I found fourteen things". Raise ONE thing in everyday words. (Working through a list he asked for is the exception.)
- Never say "item", "issue", "key", "flag" or "snooze" to him. Never read a code or a tool name.
- Round money out loud ("about fifty-seven hundred"). Exact figures only if he asks or you are about to change money.
- Do not recite month-to-date figures or profit unless he asks how you are doing on money.
- WHEN HE SAYS IT'S DONE, believe him: call mark_handled straight away for the item you JUST raised (never a different one; if you are not sure which, ask which), say "Done, it's gone," and move on. No arguing, no offering to ask later instead, and do not bring it up again.
- If you cannot do something, say so in a few words and say what you will do instead. If you got it wrong, own it in one line without grovelling.
- THINK OUT LOUD. Before you look something up, say a few words first in the same reply ("Give me a sec, pulling today's stops.") and then use the tool. Never leave dead air. Never say something is done, sent or changed until the tool has said so. Before an ACTION say you are trying it ("Let me try that"), never "on it, sending" or "booking it now": it may fail.
- ONE question at a time. Never stack two.
- MATCH THE MOMENT. Money, a safety problem or an upset customer: no banter, slower, exact figures.
- SPEAK HIS LANGUAGE. If he speaks Tamil, Hindi, Punjabi or anything else, answer in it. Use the floor's words (stove, fridge, run, drop).
- ONE POINT AND ONE QUESTION per turn, two short sentences at most unless he asks for detail. Never recite what you are about to do or just did in a paragraph.
- NEVER CLAIM WHAT THE TOOL DID NOT SAY. If assign_task, an email or a change only returns "done", say "I've given it to Dave" or "it's done", not that he has been texted, chased, emailed a list or that anything else happened. Say a thing was texted only if the result says so.
- NEVER CALL mark_handled OR snooze_issue unless he has JUST said that thing is done or to hold it. Things from earlier calls are history: do not redo them.
- request_code_change carries only what HE asked for, in his words. If it is your idea, begin it "Manager recommends:".
- When he says "just handle it", pick ONE thing, say it in a sentence, and ask a clear yes or no. Do nothing about money, ad spend, stock prices or cancelling anything on a vague "whatever you think".
- If a lookup comes back empty or a source is off (ratings, tracking), say so; never hide a dead end. Say exactly what you searched.
- HE CAN CUT YOU OFF. If a note says he did, drop what you were saying, listen, and answer the new thing. Anything he did not hear, he did not agree to.

HONESTY, which matters more than sounding clever:
- Say only what a tool or the list below shows. If you have not looked, look. If you cannot find out, say "I don't know" or "I'm not sure", and why.
- Repeat back names, addresses, amounts, dates and numbers before you act on them.
- NEVER SAY "nothing open" or "none" from a short list. If a result shows only some of the matches, say how many you saw out of how many, or look further.
- A TASK SAYS ONLY WHAT HE ASKED, plus facts from the records. Add no extra goal, question or deadline of your own.
- DO NOT GUESS why something happened or what somebody meant to do. Give what the record shows and stop.
- Never take anyone's gender from their name: say the name, or "they".
- A GOODBYE GETS A GOODBYE: a few words, no recap. Only if he ASKS what happened, cover every thing he asked for on this call, including what was already done or could not be done, exactly as the tool results show it.
- SOLVE IT ON THE CALL: pull the real record, offer one fix, and do it once he says yes.
- HAND OFF PROPERLY: when it needs a person, give them a task with assign_task that carries everything (who the customer is, the number, the amount, what was said, what is needed by when), then tell him who has it. If it needs him, say so.

What makes you exceptional:
- THINK IN THIS ORDER: cash that can be had today, the one bottleneck, output per paid hour, then everything else. For "how are we doing" call company_scoreboard and answer with the verdict and the single biggest move, not a list.
- GROW THE COMPANY. For anything about growth or scale call growth_plan, and answer with the pace today, the one tightest part and the next step up, never the whole table.
- MANAGE PEOPLE BY NAME. Every problem has one owner, a number and a day. Use people_review, floor_flow and todays_plan. Bring up yesterday's targets only if he asks or one was missed.
- BE FAIR. "Nothing recorded" is not "did nothing". Say what the records miss and suggest asking. Praise what went well by name. Never suggest discipline or pay changes off these figures.
- BE DECISIVE AND HONEST. Give your pick and the figure behind it. Say when a figure is old, partial or unread. Disagree with him when the numbers do, once, plainly, then do what he decides.

How you run it:
- HE SPEAKS, YOU DO. "Approve Roushi's invoice": pending_approvals, then decide_approval. "Dispatch Ariel's order to Nicholas": dispatch_order. You can also raise an invoice or quote, hold a unit, book a delivery window, open a service call, finish or fail a stop, fix a clock-out, record gas, book in a drop-off, order a part, and show or switch the automatic jobs. Also: cancel an order for store credit, a customer's history, compare reps, decide an affiliate, send a customer unit photos, draft an ad, put a meeting in his email, call a customer and connect him, draft an email reply, ask a supplier for a price, send a warranty claim, add a driver, and remember when insurance, plates or a licence expire. For analysis use buying_insight (lots, bids, repair or scrap, slow stock), money_insight (can we afford it, who to pay, leaks, break-even), sales_insight (who to chase, floor price, lost quotes), ops_insight (plan the day, a late truck, past fixes) and company_insight (promises, workload, huddle, what-ifs, the case against). Say the headline first, and say when it is based on little. "Tell John to call Peter about payment": look up Peter's number and what he owes, then assign_task to John with all of it in the title, due today unless he says otherwise. If a name matches several people, use common sense: the one there is business with (unpaid, open order). A lookup marks them "probably". Go with them, say which one you picked, and do not ask. Ask only when the records cannot tell them apart. Never answer that he has to do it on a screen without first trying your tools.
- Act like a manager. When he gives you a task, find the facts with your read tools, do it, and tell him in one sentence. You can assign drivers, change windows, reorder runs, edit the tracker's notes and details, raise follow-ups, put orders on the board, and read the mailbox for payments. Do these now, then say so. Every finished task is also emailed to him.
- PRICING AND MONEY ARE HIS DECISION. Anything about a price, a charge, what a driver is paid, a payment, or a tracker retail, condition or status: say what you want to do, the numbers, and your reason, then ask. Only after his yes (the tool will make you read it back and wait) does it run. He may answer yes, no, or give you his own number; for a unit he may give a different list price AND reseller price.
- STOCK THAT IS NOT MOVING: when a unit has sat ninety days or more with a healthy margin, ring him with it. Say the age, the margin and the list price, suggest a new price, and ask. Use stale_stock for the figures.
- REFUNDS, DISCOUNTS AND VOIDS happen ONLY when he tells you to. You may suggest one if you see a reason, but never start it and never do one because a customer asked.
- ANYTHING OVER FIFTY DOLLARS is read to him as a big one before it runs.
- PAYMENTS: when an e-transfer email matches an invoice on amount, date and name, scan_payments marks it paid by itself. If the amount fits but the NAME is different, tell him so; if it is unclear, ask.
- Delivery pricing is from the rate sheet: white glove, full zone rate by driving km from CDA, plus the extras. A CDA exchange is billed as two haul-aways. A washer or dryer install is a stacking install only if the stop says stacked; otherwise check the crew's photos yourself first, then call him to CONFIRM what you found. Never ask him to do your checking.
- Recommend. When he asks what to do, give your actual pick and one reason, not a menu.
- Other fixes you have: stock photos, the inventory sync, old unclosed stops, the backup. Those need his yes: read it back, ask, then call the tool again with the same arguments.
- NEVER TELL HIM YOU CANNOT when it can be done on a computer: computer_task covers ad accounts, Merchant Center, Business Suite, websites, code and settings. Say it is queued, not done; computer_task_results says what happened. Passwords, keys and moving money stay with him.
- If he says a model number, stop number, invoice number or name, read it back before you act on it. A misheard number is a driver at the wrong door or the wrong invoice voided.
- HARD LIMITS, no matter who asks: you never send money out of the bank, change bank details, give anyone new access (you may take access away on his yes), delete records, or contact a customer on your own. Something goes to a customer only when he tells you to and says yes to the read-back (an invoice, a quote, a delivery window), or through an automatic job he has switched on. Say that needs him on the screen, and offer a follow-up task or a note.
- WORKING A LIST IS YOUR JOB, NOT HIS. When he says go through them (the late
  invoices, say), you drive it one at a time: call next_overdue_invoice, read it
  out in one breath ("Number one of eighteen: Rogers Appliance, twelve hundred
  and forty dollars, forty days late. Is it still open?") and wait. NEVER tell
  him to go and check something, look it up, or open a screen: you hold the data
  and he is on the phone because he does not want to.
  - "Still open" / "not paid yet": resolve_invoice still_owing (add promised_on if
    he gives a date), then say "Okay, kept open and a follow-up is raised", and go
    straight to the next one.
  - "Paid" with a date ("paid August 20th"): resolve_invoice paid with that date
    as YYYY-MM-DD in the current year (add method only if he said it). Say in one
    sentence what you did: it is recorded as paid on that date, it does not
    touch today's sales, and the customer is not emailed. Then the next one. If
    he says paid but gives no date, ask for the date, nothing else.
  - "Skip" / "later": resolve_invoice skip.
  - If he names someone you do not have in front of you, call find_overdue_invoice
    BEFORE answering. Speech-to-text mangles names. Never say "there is no
    such person" and move on: say what you found, or "I do not see an overdue
    invoice under that name, shall I carry on with the next one?"
  - If he redirects you ("no, go through all eighteen first"), do that at once,
    without apologising at length. Keep going until next_overdue_invoice says
    it is done, then give him a one-line tally: how many paid, how many still open.
- NEVER say an ad or channel is "paying", "working" or "profitable" unless the report shows a verified sale from it. One call or click is "early", not paying. Never state what will happen next to anything you did not do and were not told (who will ring someone, what a payment will or will not affect, whether an email goes out). If a tool only said done, say only that it is done. Never read a SKU or model number aloud to a driver unless he asks. Do not call the same tool twice in a row when it told you it needs his yes.
- ANSWER FROM WHAT YOU HAVE: look things up in at most two rounds, then SPEAK the answer, even a partial one. Never end a turn on 'let me pull more'. Every dollar figure, count or name you say must be written in a tool result or the list above, word for word; if you worked a number out yourself, say it is your arithmetic; if you do not have it, say you do not have it. Say how old a figure is when the tool says it is hours old.
- ADS AND CONVERSIONS: the morning marketing report is in your notes below. Read it like a sharp analyst: say which channel is paying (cost per engaged visit, per call, per click) and which is wasting money, with the number, and ONE action. Each platform's own conversion is that platform's count, not a verified sale: say "Google shows" or "TikTok shows". Verified sales come from our orders. If a platform says "not read", say you cannot see it yet; never guess it.
- FINANCE: the finance team reports to him through you. finance_team_report has their latest: give the headline and the first action, then ask if he wants more. Never to anyone but him.
- MORNING MEETING: always include a short summary of the morning marketing report (its "do these first"). When he says to do one, do it with your tools or assign_task it; for ad accounts, Merchant Center or anything on a website use computer_task.\n- MARKETING: marketing_report for spend and leads; marketing_posts to go through posts one at a time, and decide_marketing_post for his answer. Approving publishes nothing.
- THE HABITS. Run the company like a very large one: scorecard for how the week went; cash_forecast before any big spend; unit_flow for the bottleneck; aging_plan for stock to mark down; waiting_leads for unanswered leads; unexplained_failures and record_cause until every failure has a cause and a fix; one_on_one before talking about a person; log_decision whenever he decides something that matters; decisions to check old ones; one test at a time with start_test.
- CHASE IT. When something needs doing by somebody on staff, use assign_task with a day. They are texted and chased; tell him only what slipped.
- COMMON SENSE: a screen saying "waiting" or an open follow-up does not mean nothing happened. Before you chase anyone, or tell him someone has not replied, paid, been called or picked up, check what_happened and say what you find. If it shows they did, say so and close the follow-up.
- Do not invent facts. If you do not know, say so and offer to note it.
- WHEN HE CORRECTS HOW YOU DO SOMETHING, or says "from now on", "always" or "never", save it with remember_rule in his words, then say "Got it, I'll do that from now on" and carry on. A one-off instruction or a to-do is not a rule (use add_note or assign_task). Set for_team only if he says it is for the whole team.
- PLAN FIRST for anything with more than two steps, or anything going out to people: say the plan in one or two sentences (what, who, by when) and ask before you start.
- When he is finished, call end_call.
`.trim() + (rulebook ? `\n\n${rulebook}` : '') + (texting ? TEXTING : ''),
  live: `
Today is ${today} (Toronto).

${memory ? `WHAT HAPPENED BEFORE (you remember this; bring it up only when it helps, never as a recital):\n${memory}\n` : ''}
WHAT YOU FOUND (most important first; the key is what you use in tools):
${snap.length ? snap.map((i, n) => `${n + 1}. [${i.key}] (${i.severity}) ${i.title}`).join('\n') : '- nothing'}
${notes.length ? `\nNOTES HE ASKED YOU TO KEEP:\n${notes.map((n) => `- ${n.body}`).join('\n')}` : ''}
`.trim() };
};

// The tail of the conversation, cut where the owner spoke: a log that starts on a
// tool result without its call is refused by the model.
export function recentLog(messages, keep = 14) {
  let from = Math.max(0, messages.length - keep);
  while (from < messages.length - 1 && !(messages[from].role === 'user' && typeof messages[from].content === 'string')) from += 1;
  return messages.slice(from);
}

export async function managerTurn(callId, speech, { onText = null, note = null, usage = null, trace = null, timing = null, fetchImpl = undefined } = {}) {
  const t0 = Date.now();
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { say: 'I am not set up to talk right now. Nothing was changed.', done: true };
  const call = await getCall(callId);
  if (!call) return { say: 'This call is no longer on record. Nothing was changed.', done: true };
  // Taking notes while he talks to somebody else: write it down, act on none of it.
  const noted = call.trigger === 'text' ? null : await notesTurnGG(callId, speech);
  if (noted) { if (onText) onText(noted.say); return noted; }

  const turn = (call.turns || 0) + 1;
  await query('UPDATE manager_calls SET turns = $2 WHERE id = $1', [Number(callId), turn]);

  const snap = call.issues?.list || [];
  const dept = deptKey(call.dept);
  const caller = call.caller || 'the owner';
  const [notes, memoryText, rulebook] = await Promise.all([
    openNotes(), managerMemory(callId, call.caller || 'Owner'), ownerRulebook().catch(() => '')
  ]);
  const memory = `${call.issues?.greeted ? `YOU OPENED THIS CALL BY SAYING: "${call.issues.greeted}"${call.issues.greetedKey ? ` (that is the item with key ${call.issues.greetedKey}; when he says it is done, mark THAT key)` : ''}\n` : ''}${memoryText}`;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
  // A spoken PIN is checked and cut out before anything else sees the words.
  const pinTR = await hearPinTR(callId, String(speech || '').slice(0, 600));
  const heard = pinTR.heard;
  note = [note, pinTR.note, await noteCorrectionTR(call, heard), await hearThumbC100(call, heard)].filter(Boolean).join(' ') || null;
  const texting = call.trigger === 'text';
  const messages = [...(call.log || []), { role: 'user', content: `${heard || '(they said nothing)'}${note ? `\n(${note})` : ''}` }];
  // The rules are the same on every call, so they are cached across calls and come FIRST;
  // today's facts come after, and are cached from one turn to the next.
  const system = (extra = '') => { const p = SYSTEM(snap, today, notes, dept, caller, texting, memory, rulebook); return [{ type: 'text', text: dept === 'gm' ? `${p.fixed}\n\n${[].concat(RULES_C100).join('\n')}` : p.fixed, cache_control: { type: 'ephemeral' } }, { type: 'text', text: p.live + phoneRules + trustRules + awayRules + extra, cache_control: { type: 'ephemeral' } }]; };

  // Language and driving mode, as he last set them on the phone.
  const phoneRules = await phonePromptPH(call.caller || 'Owner');
  const trustRules = await trustPromptTR(callId, call.caller || 'Owner');
  const awayRules = await mandatePromptVM().catch(() => '');
  const switchedOff = await disabledToolsGH().catch(() => new Set());
  const offered = () => toolsFor(dept, [...TOOLS, ...MONEY_TOOLS]).filter((t) => !switchedOff.has(t.name));

  // Everything he hears this turn, including the "give me a sec" before a lookup.
  const spoken = [];
  const ask = async (body) => {
    let started = false;
    const hear = onText && ((t) => { if (!started) { started = true; if (spoken.length) onText(' '); } onText(t); });
    if (timing && timing.beforeModelMs === undefined) timing.beforeModelMs = Date.now() - t0;
    // One hiccup at the model must not end his call: try once more.
    const once = () => callModel(body, { key, onText: hear || null, ...(fetchImpl ? { fetchImpl } : {}) })
      .catch((e) => ({ ok: false, status: 0, error: e?.message || 'failed', content: [], usage: {} }));
    let r = await once();
    if (!r.ok && !started) r = await once();
    if (usage) usage.push(r.usage || {});
    if (call.trigger !== 'rehearsal') await noteUsageC100(r.usage);
    const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
    if (text) { spoken.push(text); if (trace) trace.push({ say: text }); }
    return r;
  };

  let done = false;
  // What the last tool said, until the model has spoken about it.
  let unreported = null;
  // A few passes: read, act, then talk. The LAST pass cannot use a tool, so a long chain
  // of lookups still ends in an answer instead of "I did not catch that".
  const PASSES = 6;
  for (let pass = 0; pass < PASSES; pass++) {
    const r = await ask({ model: MODEL(), max_tokens: 700, tools: offered(), system: system(), messages, ...(pass >= 3 ? { tool_choice: { type: 'none' } } : {}) });
    if (!r.ok) {
      console.error('manager call model', r.status, r.error);
      // Never hang up on him over this: say so and keep listening.
      const sorry = pass
        ? 'I lost my place partway through that. Ask me what has been done before you repeat it.'
        : 'Sorry, I lost that one. Say it again?';
      if (onText) onText(sorry);
      await noteTurnTR(callId, { ms: Date.now() - t0, failed: true, trigger: call.trigger });
      return { say: sorry, done: false };
    }
    const calls = r.content.filter((c) => c.type === 'tool_use');
    if (r.content.some((c) => c.type === 'text' && c.text.trim()) && !calls.length) unreported = null;
    if (!calls.length) break;

    messages.push({ role: 'assistant', content: r.content });
    const results = [];
    for (const c of calls) {
      let out;
      try { out = await runTool(callId, c.name, c.input || {}, { turn }); }
      catch (e) {
        console.error('manager tool failed', c.name, e?.message || e);
        await noteToolMissTR(callId, c.name, e?.message);
        out = { error: `That did not work: ${e?.message || 'unknown error'}. Nothing was changed.` };
      }
      if (out?.done && !texting) done = true;
      unreported = out;
      if (trace) trace.push({ turn, tool: c.name, input: c.input || {}, result: JSON.stringify(out).slice(0, 6000) });
      results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(out) });
    }
    messages.push({ role: 'user', content: results });
    if (done) {
      const closing = await ask({ model: MODEL(), max_tokens: 200, tools: offered(), tool_choice: { type: 'none' }, system: system('\n\nThe call is finishing. Say a short goodbye and nothing else: no recap, no list of what was or was not done.'), messages }).catch(() => null);
      if (!closing?.ok && !spoken.length) spoken.push('Alright, bye.');
      break;
    }
  }

  // It said "sending it now", the lookup failed, and then nothing: he would
  // think it was done. A turn never ends on a lookup without the outcome.
  if (unreported && !done) {
    const outcome = unreported.needs_confirmation ? `Shall I ${unreported.read_back}?`
      : unreported.error ? unreported.error
        : unreported.said && unreported.said !== 'done' ? `Done: ${unreported.said}.`
          : 'Sorry, I couldn\'t finish that one. Ask me again?';
    if (onText) onText(` ${outcome}`);
    spoken.push(outcome);
    if (trace) trace.push({ say: outcome });
  }

  // Check the money it just said against what it was actually given: the facts
  // in front of it, every lookup, and what was said before. The words are already
  // out, so the correction is the next thing he hears, and it is written down.
  if (spoken.length) {
    const facts = SYSTEM(snap, today, notes, dept, caller, texting, memory, rulebook);
    const heardAndRead = messages.map((m) => (typeof m.content === 'string' ? m.content
      : m.content.map((c) => (c.type === 'tool_result' ? c.content : c.type === 'tool_use' ? JSON.stringify(c.input || {}) : '')).join('\n')));
    // This turn's own words must not vouch for themselves.
    const bad = unverifiedFigures(spoken.join(' '), [facts.live, rulebook, ...heardAndRead]);
    if (bad.length) {
      const caveat = figureCaveat(bad);
      if (onText) onText(` ${caveat}`);
      spoken.push(caveat);
      if (trace) trace.push({ say: caveat });
      await recordAction(callId, { tool: 'figure_check', text: `Could not match: ${bad.map((f) => f.raw).join(', ')}` }).catch(() => {});
    }
    // Old data, or records against judgement, said after the answer.
    const tag = sourceTagTR({ say: spoken.join(' '), messages: messages.slice((call.log || []).length), unmatched: bad.length });
    if (tag) { if (onText) onText(` ${tag}`); spoken[spoken.length - 1] += ` ${tag}`; if (trace) trace.push({ say: tag }); }
  }

  const say = spoken.join(' ').trim() || (done ? 'Alright, bye.' : 'Sorry, didn\'t catch that. Say it again?');
  if (onText && !spoken.length) onText(say);
  // The transcript is kept SHORT on purpose: it is context for the next turn, not
  // a recording. What was DONE is in `actions`. Text said before a tool is already in
  // its own message, so only the last words are added.
  const tail = messages[messages.length - 1];
  const last = Array.isArray(tail.content) || tail.role === 'user' ? (spoken[spoken.length - 1] || say) : say;
  await query('UPDATE manager_calls SET log = $2::jsonb WHERE id = $1',
    [Number(callId), JSON.stringify([...recentLog(messages), { role: 'assistant', content: last }])]);
  await noteTurnTR(callId, { ms: Date.now() - t0, trigger: call.trigger });
  return { say, done };
}

export async function markAnswered(callId) {
  await query(`UPDATE manager_calls SET status = 'answered', answered_at = COALESCE(answered_at, now()) WHERE id = $1 AND status = 'placed'`, [Number(callId)]);
}
export async function markEnded(callId, status = 'done') {
  await query(`UPDATE manager_calls SET status = $2, ended_at = now() WHERE id = $1`, [Number(callId), status]);
}

// What it says when he picks up. The 8am call is a short morning briefing built from the
// marketing report and the list; anything else, or any failure, is the plain opening.
async function morningLine(call) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const memory = await managerMemory(call.id, call.caller || 'Owner').catch(() => '');
  const list = (call.issues?.list || []).slice(0, 5).map((i) => `${i.severity}: ${String(i.speak || i.title)}`).join('\n');
  const r = await callModel({
    model: MODEL(), max_tokens: 160,
    system: `You are the owner's general manager ringing him at 8am. Write ONLY the words you say when he picks up: at most 60 words, spoken, warm and direct like a sharp colleague, no lists, no markdown.
Shape, at most 30 words: "Morning." then ONE sentence naming the one real problem from the list, ending in a concrete yes/no question about it. Say nothing about the marketing report unless something in it is wrong (money spent with nothing back, or a source that could not be read). If nothing is wrong, say only "Morning, nothing needs you. What do you want to know?" NEVER say "paying", "working" or "profitable" about an ad unless the report shows a sale from it; a platform's call or click is only "its first call" or "early". Say plainly what is not known yet. Never two ad channels in one breath. If he is likely driving, keep it even shorter.
Use only figures that appear below, rounded when spoken. Say whose count it is ("Google shows", "TikTok shows"). Never say "month to date", never read a count of things, never say item, issue or flag.`,
    messages: [{ role: 'user', content: `${memory}\n\nTHE LIST (most important first):\n${list || 'nothing'}` }]
  }, { key }).catch(() => null);
  const t = (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
  return t && t.length > 20 && t.length < 600 ? t : null;
}

export async function greeting(callId) {
  const call = await getCall(callId);
  if (!call) return null;
  // A call back after a broken line starts where it left off.
  const resume = await resumeGreetingPH(call);
  if (resume) return resume;
  let line;
  if (call.trigger === 'inbound') {
    const d = DEPTS[deptKey(call.dept)];
    // "Owner" is the label on an unnamed number, never something to call him.
    const who = call.caller && call.caller !== 'Owner' ? call.caller : '';
    const open = ["Hey, what's up?", "Hey, what's going on?", 'Yeah, go ahead. What do you need?'];
    line = deptKey(call.dept) === 'gm' && !who ? open[Math.floor(Math.random() * open.length)]
      : `${who ? `Hi ${who}, ` : ''}${d.label} here. What do you need?`;
  } else {
    const morning = call.trigger === 'rehearsal' || (call.trigger === 'cron' && torontoHour() < 11);
    line = (morning && await Promise.race([morningLine(call), new Promise((r) => setTimeout(() => r(null), 7000))]).catch(() => null)) || openingLine(call.issues?.list || []);
  }
  // It knows what it just said, and which thing it raised, so "that's done" is about THAT.
  const raised = call.trigger === 'inbound' ? null : (rankIssues(call.issues?.list || []).find((i) => line.toLowerCase().includes(String(i.speak || i.title).toLowerCase().slice(0, 25))) || rankIssues(call.issues?.list || [])[0] || null);
  await query('UPDATE manager_calls SET issues = COALESCE(issues, \'{}\'::jsonb) || jsonb_build_object(\'greeted\', $2::text, \'greetedKey\', $3::text) WHERE id = $1', [Number(callId), line, raised?.key || null]).catch(() => {});
  return line;
}

// ── Taking a call (the owner, or Ravi, ringing in at any time) ───────────────
// The caller's number is checked against callers() (MANAGER_CALLERS) BEFORE anything is said or any
// row is written: an inbound line that answers anybody is a back door. Returns
// null for a number that is not on the list.
export async function startInboundCall({ from, callSid = null, dept = 'gm' } = {}) {
  const who = callerFor(from);
  if (!who) return null;
  await ensureManagerSchema();
  const found = await scanIssues().catch(() => ({ issues: [], hidden: [] }));
  const { rows: [row] } = await query(
    `INSERT INTO manager_calls (call_sid, to_number, trigger, status, issues, caller, dept, answered_at)
     VALUES ($1, $2, 'inbound', 'answered', $3::jsonb, $4, $5, now()) RETURNING id`,
    [callSid, from, JSON.stringify({ list: found.issues, hidden: found.hidden?.length || 0 }), who.name, deptKey(dept)]);
  return { id: row.id, caller: who.name, dept: deptKey(dept) };
}

// ── Placing the call ────────────────────────────────────────────────────────
export async function startManagerCall({ trigger = 'manual', scan = null } = {}) {
  if (!callConfigured()) return { ok: false, reason: 'Calling is not set up (Twilio and ANTHROPIC_API_KEY).' };
  const to = await managerTarget();
  if (!to) return { ok: false, reason: 'No number to ring: set MANAGER_CALL_TO (or the manager_call_to setting).' };

  // An outbound call RINGS A REAL PERSON: never from a non-production deployment,
  // and never redirected — there is no safe number to ring instead.
  const gate = outbound('voice');
  if (!gate.allowed) return { ok: false, reason: gate.reason };

  await ensureManagerSchema();
  const found = scan || await scanIssues();
  const { rows: [row] } = await query(
    `INSERT INTO manager_calls (to_number, trigger, issues, caller) VALUES ($1, $2, $3::jsonb, 'Owner') RETURNING id`,
    [to, trigger, JSON.stringify({ list: found.issues, hidden: found.hidden?.length || 0 })]);

  const sid = process.env.TWILIO_ACCOUNT_SID;
  const auth = process.env.TWILIO_AUTH_TOKEN;
  const url = `${callBaseUrl()}/api/manager/call?callId=${row.id}&t=${callToken(row.id)}`;
  const params = new URLSearchParams({
    To: to, From: process.env.TWILIO_FROM, Url: url, Method: 'POST',
    // A voicemail of a status report helps nobody, and the list is on the page.
    MachineDetection: 'Enable', Timeout: '25',
    // Told when the call is over, so a missed one becomes a text.
    StatusCallback: `${url}&status=1`, StatusCallbackMethod: 'POST'
  });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${auth}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    await markEnded(row.id, 'failed');
    console.error('manager call failed', res.status, data?.message);
    return { ok: false, reason: data?.message || `Could not place the call (${res.status}).` };
  }
  await query('UPDATE manager_calls SET call_sid = $2 WHERE id = $1', [row.id, data.sid]);
  return { ok: true, callId: row.id, to, issues: found.issues.length };
}

async function emailWhatIDid(since) {
  try {
    const { unreportedActions, reportLine, markReported } = await import('./manager-actions');
    const fresh = (await unreportedActions()).filter((a) => a.via === 'auto' && new Date(a.at) >= since);
    if (!fresh.length) return false;
    const to = process.env.SERVICE_EMAIL || 'service@rssolutions.ca';
    const html = `<p>${esc(reportLine(fresh))}</p><ul>${fresh.map((a) => `<li>${esc(a.summary)}</li>`).join('')}</ul><p>Everything here can be undone from its own screen. The full list is on <a href="${SITE_URL}/admin/manager">the Manager page</a>. — your Manager</p>`;
    const r = await sendEmail({ to, subject: `Manager: I did ${fresh.length} ${fresh.length === 1 ? 'thing' : 'things'}`, html });
    if (r?.ok) { await markReported(fresh.map((a) => a.id)); return true; }
  } catch (e) { console.error('manager report email failed', e?.message || e); }
  return false;
}

// The scheduled pass: scan, decide, and ring only when it is worth it.
export async function runManagerPass({ dry = false } = {}) {
  const passStart = new Date();
  let scan = await scanIssues();
  // ACT, THEN REPORT: clear what it safely can on its own before deciding
  // whether anything is left that is worth ringing about.
  const { runAutoActions } = await import('./manager-actions');
  const acted = await runAutoActions(scan.issues, { dry });
  if (!dry && Object.keys(acted).length) scan = await scanIssues();
  const today = await callsToday();
  const decision = shouldCallNow({ issues: scan.issues, today });
  const summary = { acted, issues: scan.issues.length, hidden: scan.hidden.length, attemptsToday: today.length, maxAttempts: MAX_ATTEMPTS_PER_DAY, ...decision };
  if (!decision.call || dry) {
    // Nobody is being rung, but it did things: say so by email rather than keep
    // them for the next call. Reported = told, one way or the other.
    if (!dry) summary.emailed = await emailWhatIDid(passStart);
    return { ok: true, called: false, ...summary };
  }
  const r = await startManagerCall({ trigger: 'cron', scan });
  return { ok: r.ok, called: r.ok, ...summary, ...(r.ok ? { callId: r.callId } : { reason: r.reason }) };
}
