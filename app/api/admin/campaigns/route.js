import { NextResponse } from 'next/server';
import { getSession, isAdmin, validEmail, normalizeEmail } from '../../../../lib/auth';
import { emailConfigured } from '../../../../lib/email';
import { smsConfigured, smsMarketingConfigured } from '../../../../lib/sms';
import { audience, audienceCounts, consentCounts, sendEmailCampaign, sendSmsCampaign, campaignRecipients, emailHtml } from '../../../../lib/campaigns';
import { composeCampaignEmail } from '../../../../lib/campaign-compose';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 300; // a few hundred emails, paced under Resend's rate limit

async function admin() {
  const s = await getSession();
  return !!(s && isAdmin(s));
}

const SEGMENTS = ['all', 'buyers', 'members'];

// Live audience counts + channel config for the composer.
export async function GET(req) {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  const sp = new URL(req.url).searchParams;
  const seg = sp.get('segment');
  const segment = SEGMENTS.includes(seg) ? seg : 'buyers';
  if (sp.get('key')) return NextResponse.json({ recipients: await campaignRecipients(sp.get('key')) });
  const channel = sp.get('channel') === 'sms' ? 'sms' : 'email';
  const counts = await audienceCounts(segment);
  // How many of that segment we may LAWFULLY message, and why the rest we may
  // not. The composer shows this before the message is written: "412 customers"
  // and "412 people you can email" are different numbers, and finding that out
  // after pressing send is how the wrong thing gets sent.
  const consent = await consentCounts(segment, channel).catch(() => null);
  return NextResponse.json({
    segment, channel, counts, consent,
    emailConfigured: emailConfigured(), smsConfigured: smsConfigured(),
    // False means marketing would go out on the OPERATIONS number — the one
    // drivers get their sign-in codes on. Not fatal, but the composer says so.
    smsMarketingConfigured: smsMarketingConfigured()
  });
}

export async function POST(req) {
  if (!(await admin())) return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
  let body;
  try { body = await req.json(); } catch { body = {}; }

  const channel = body.channel === 'sms' ? 'sms' : 'email';
  const segment = SEGMENTS.includes(body.segment) ? body.segment : 'buyers';
  const subject = String(body.subject || '').trim();
  const message = String(body.message || '').trim();
  const testTo = String(body.testTo || '').trim();
  let html = channel === 'email' && body.html ? String(body.html) : '';
  let head = '';

  if (!message) return NextResponse.json({ error: 'Write a message first.' }, { status: 400 });
  if (channel === 'email' && !subject) return NextResponse.json({ error: 'Email needs a subject.' }, { status: 400 });
  if (channel === 'email' && body.action !== 'preview' && !emailConfigured()) return NextResponse.json({ error: 'Email isn\'t configured (RESEND_API_KEY).' }, { status: 503 });
  if (channel === 'sms' && !smsConfigured()) return NextResponse.json({ error: 'SMS isn\'t configured (set TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM).' }, { status: 503 });

  // Every email campaign is designed: unless the caller brought its own HTML, build it from live stock.
  if (channel === 'email' && !html) {
    const designed = await composeCampaignEmail({ subject, message }).catch((e) => { console.error('campaign design failed', e.message); return null; });
    if (!designed) return NextResponse.json({ error: 'Could not build the email: no appliances with photos could be read. Nothing was sent.' }, { status: 503 });
    ({ html, head } = designed);
  }
  if (body.action === 'preview') {
    if (channel !== 'email') return NextResponse.json({ error: 'Only email has a preview.' }, { status: 400 });
    return NextResponse.json({ preview: emailHtml(message, { name: '', email: 'customer@example.com', consentBasis: 'implied_purchase' }, html) });
  }

  // ---- test send (single recipient) ----
  if (testTo) {
    if (channel === 'email') {
      if (!validEmail(testTo)) return NextResponse.json({ error: 'Enter a valid test email.' }, { status: 400 });
      const result = await sendEmailCampaign({ recipients: [{ name: '', email: normalizeEmail(testTo) }], subject, message, html, head, test: true });
      return NextResponse.json({ ok: true, test: true, result });
    }
    const result = await sendSmsCampaign({ recipients: [{ name: '', phone: testTo }], message, test: true });
    return NextResponse.json({ ok: true, test: true, result });
  }

  // ---- full campaign ----
  const recipients = await audience(segment);
  const result = channel === 'email'
    ? await sendEmailCampaign({ recipients, subject, message, html, head, segment, skip: Array.isArray(body.skip) ? body.skip : [], campaignKey: String(body.campaignKey || '') })
    : await sendSmsCampaign({ recipients, message });
  return NextResponse.json({ ok: true, result });
}
