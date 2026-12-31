import { NextResponse } from 'next/server';
import { JOB_TITLES, resumeProblem } from '../../../lib/careers';
import { honeypotTripped, clientIp } from '../../../lib/antifraud';
import { sendEmail, esc } from '../../../lib/email';
import { SERVICE_EMAIL } from '../../../lib/constants';

export const runtime = 'nodejs';

// Per instance only: enough to stop one source filling the inbox in a burst.
const hits = new Map();
function tooMany(ip) {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 3600000) { hits.set(ip, { n: 1, t: now }); return false; }
  return ++h.n > 5;
}

const fail = (error, status = 400) => NextResponse.json({ ok: false, error }, { status });

export async function POST(req) {
  let form;
  try { form = await req.formData(); } catch { return fail('Please fill in the form and try again.'); }
  const text = (k, max) => String(form.get(k) || '').trim().slice(0, max);
  if (honeypotTripped({ website: text('website', 200) })) return NextResponse.json({ ok: true });

  const job = text('job', 80);
  const name = text('name', 100).replace(/\s+/g, ' ');
  const email = text('email', 160);
  const phone = text('phone', 40);
  const message = text('message', 2000);
  if (!JOB_TITLES.includes(job)) return fail('Please choose a job.');
  if (!name) return fail('Please enter your name.');
  if (!/^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(email)) return fail('Please enter a valid email address.');
  if (phone.replace(/\D/g, '').length < 10) return fail('Please enter a phone number we can reach you on.');

  const file = form.get('resume');
  if (!file || typeof file === 'string') return fail('Please attach your resume.');
  const bytes = Buffer.from(await file.arrayBuffer());
  const problem = resumeProblem(file.name, bytes.length, bytes);
  if (problem) return fail(problem);
  if (tooMany(clientIp(req))) return fail('Too many applications from this connection. Please try again later.', 429);

  const ext = file.name.toLowerCase().match(/\.(pdf|docx|doc)$/)[1];
  const sent = await sendEmail({
    to: SERVICE_EMAIL,
    replyTo: email,
    subject: `Job application: ${job} - ${name}`,
    html: `<p><b>${esc(job)}</b></p>
      <p>Name: ${esc(name)}<br>Phone: ${esc(phone)}<br>Email: ${esc(email)}</p>
      ${message ? `<p style="white-space:pre-wrap">${esc(message)}</p>` : ''}
      <p>Resume attached. Reply to this email to answer the applicant.</p>`,
    attachments: [{ filename: `Resume - ${name.replace(/[^\p{L}\p{N} ._-]/gu, '')}.${ext}`, content: bytes.toString('base64') }]
  });
  if (!sent.ok) return fail(`We could not send your application just now. Please email your resume to ${SERVICE_EMAIL}.`, 502);
  return NextResponse.json({ ok: true });
}
