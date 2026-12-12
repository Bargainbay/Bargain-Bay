// The Manager page's data and its buttons. ADMIN only: the agent can change the
// catalogue and refresh stock by voice, and the number it rings is the owner's.
import { NextResponse } from 'next/server';
import { getSession, isAdmin } from '../../../../lib/auth';
import { scanIssues, loadSnoozes } from '../../../../lib/manager-issues';
import {
  startManagerCall, recentCalls, openNotes, ensureManagerSchema, callConfigured, managerTarget
} from '../../../../lib/manager-call';
import { planStaleClose, closeStaleStops, backupNow, cdaStatus } from '../../../../lib/manager-fixes';
import { setSetting } from '../../../../lib/settings';
import { query } from '../../../../lib/db';
import { audit } from '../../../../lib/audit';
import { recentActions } from '../../../../lib/manager-actions';
import { clearFlagged } from '../../../../lib/manager-payments';
import { getChaser, saveChaser, runLeadChase } from '../../../../lib/lead-chaser';
import { sendDayReport } from '../../../../lib/manager-report';
import { listPosts, addPosts, decidePost } from '../../../../lib/manager-marketing';
import { autoState, runAutoJob, setAutoJob } from '../../../../lib/manager-auto';
import { openTasks, closeTask } from '../../../../lib/manager-chase';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

async function admin() { const s = await getSession(); return s && isAdmin(s) ? s : null; }
const denied = () => NextResponse.json({ error: 'Not authorized' }, { status: 403 });

export async function GET(req) {
  if (!(await admin())) return denied();
  try {
    // ?call=<id>: what was said on one call, to find out why it went wrong.
    const id = Number(req?.nextUrl?.searchParams.get('call')) || 0;
    if (id) {
      await ensureManagerSchema();
      const { rows: [call] } = await query('SELECT id, trigger, status, turns, started_at, ended_at, log, actions FROM manager_calls WHERE id = $1', [id]);
      return NextResponse.json({ call: call || null });
    }
    const [scan, calls, notes, snoozes, to, actions, chaser] = await Promise.all([scanIssues(), recentCalls(10), openNotes(), loadSnoozes(), managerTarget(), recentActions(30), getChaser()]);
    const last4 = (to || '').slice(-4);
    const [posts, tasks] = await Promise.all([listPosts({ limit: 30 }).catch(() => []), openTasks().catch(() => [])]);
    return NextResponse.json({ ...scan, calls, notes, snoozes, actions, chaser, configured: callConfigured(), ringsLast4: last4, posts, tasks });
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Could not scan.' }, { status: 500 });
  }
}

export async function POST(req) {
  const s = await admin();
  if (!s) return denied();
  let body = {};
  try { body = await req.json(); } catch { /* empty */ }
  try {
    switch (body.action) {
      // The Manager's automatic jobs, without having to ring it: see, preview, switch.
      case 'auto_list':
        return NextResponse.json({ jobs: Object.values(await autoState()).map((j) => ({ key: j.key, label: j.label, on: j.on, audience: j.audience })) });
      case 'auto_preview':
        return NextResponse.json(await runAutoJob(String(body.job || ''), { dry: true }));
      case 'auto_set': {
        if (typeof body.on !== 'boolean') return NextResponse.json({ error: 'On or off?' }, { status: 400 });
        const r = await setAutoJob(String(body.job || ''), body.on);
        if (r.error) return NextResponse.json(r, { status: 400 });
        await audit(s, { action: 'manager.auto_job', entity: 'setting', entityId: r.key, summary: `Automatic job ${r.key} switched ${r.on ? 'on' : 'off'}` });
        return NextResponse.json(r);
      }
      case 'call': {
        const r = await startManagerCall({ trigger: 'manual' });
        await audit(s, { action: 'manager.call', entity: 'manager_call', entityId: String(r.callId || ''), summary: r.ok ? 'Rang the owner now' : `Call not placed: ${r.reason}` });
        return NextResponse.json(r, { status: r.ok ? 200 : 409 });
      }
      case 'snooze': {
        const days = Math.min(30, Math.max(1, Number(body.days) || 3));
        const snoozes = await loadSnoozes();
        snoozes[String(body.key)] = new Date(Date.now() + days * 86400_000).toISOString();
        await setSetting('manager_snoozes', snoozes);
        return NextResponse.json({ ok: true });
      }
      case 'unsnooze': {
        const snoozes = await loadSnoozes();
        delete snoozes[String(body.key)];
        await setSetting('manager_snoozes', snoozes);
        return NextResponse.json({ ok: true });
      }
      case 'add_note': {
        await ensureManagerSchema();
        const text = String(body.text || '').trim().slice(0, 500);
        if (!text) return NextResponse.json({ error: 'Empty note.' }, { status: 400 });
        await query('INSERT INTO manager_notes (body) VALUES ($1)', [text]);
        return NextResponse.json({ ok: true });
      }
      case 'note_done': {
        await ensureManagerSchema();
        await query('UPDATE manager_notes SET done_at = now() WHERE id = $1', [Number(body.id)]);
        return NextResponse.json({ ok: true });
      }
      // Fix buttons: the same functions the phone call runs. Pressing one IS the
      // owner's yes, so there is no second confirmation here.
      case 'plan_stale': {
        const p = await planStaleClose(body.mode === 'cancel_all' ? 'cancel_all' : 'auto');
        return NextResponse.json({ total: p.total, done: p.done, cancel: p.cancel, skipped: p.skipped });
      }
      case 'close_stale': {
        const r = await closeStaleStops({ mode: body.mode === 'cancel_all' ? 'cancel_all' : 'auto' });
        await audit(s, { action: 'manager.close_stale', entity: 'jobs', summary: `Closed old stops: ${r.done} done, ${r.cancelled} cancelled, ${r.skipped.length} left alone`, detail: r });
        return NextResponse.json({ ok: true, ...r });
      }
      case 'clear_payment_flags': {
        const r = await clearFlagged({ by: s.email });
        await audit(s, { action: 'manager.clear_payments', entity: 'manager_payments', summary: `Cleared flagged e-transfers: ${r.paired} found on the ledger, ${r.cleared} cleared as already matched`, detail: r });
        return NextResponse.json({ ok: true, ...r });
      }
      case 'add_posts': {
        const r = await addPosts(Array.isArray(body.items) ? body.items : []);
        return NextResponse.json({ ok: true, ...r });
      }
      case 'decide_post': {
        const r = await decidePost(body.id, { decision: body.decision, note: body.note, by: s.email });
        if (r.ok) await audit(s, { action: 'manager.post', entity: 'marketing_post', entityId: String(r.id), summary: `Marketing post ${r.status}: ${r.title}` });
        return NextResponse.json(r, { status: r.ok ? 200 : 400 });
      }
      case 'close_task': {
        const r = await closeTask(body.id, { status: body.status, outcome: 'Closed on the Manager page' });
        return NextResponse.json(r, { status: r.ok ? 200 : 400 });
      }
      case 'save_chaser': {
        const chaser = await saveChaser({ rep: body.rep });
        await audit(s, { action: 'manager.lead_chaser', entity: 'settings', entityId: 'lead_chaser', summary: chaser.rep ? `Uncalled leads are now texted to ${chaser.rep}` : 'Uncalled leads go to the owner again', detail: chaser });
        return NextResponse.json({ ok: true, chaser });
      }
      // Previews: nothing is sent or written.
      case 'preview_chase':
        return NextResponse.json({ ok: true, chase: await runLeadChase({ dry: true }) });
      case 'preview_report': {
        const r = await sendDayReport({ dry: true, ...(/^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? { date: body.date } : {}) });
        return NextResponse.json({ ok: true, rep: r.rep, open: r.open, html: r.html });
      }
      case 'backup_now': {
        const r = await backupNow();
        return NextResponse.json({ ok: r.ok, reason: r.reason, dormant: r.dormant });
      }
      case 'cda_status':
        return NextResponse.json(await cdaStatus());
      default:
        return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e?.message || 'Failed.' }, { status: 500 });
  }
}
