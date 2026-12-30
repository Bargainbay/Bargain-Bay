// Warns before a prepaid service runs dry (/api/cron/balance-watch, every 3 hours). Same rule as
// site-watch: nothing here depends on the database. Each warning repeats at most once a day.
// Not covered: the card itself (a decline shows up here only when a balance then falls).
import { put, get } from '@vercel/blob';
import { notify } from './site-watch';

const STATE_PATH = 'alerts/balance-watch.json';
export const REPEAT_MS = 24 * 60 * 60 * 1000;
export const TWILIO_MIN_USD = 10;
export const VOICE_MIN_CREDITS = 20000;

const getJson = async (url, init) => {
  const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(15000) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
};

async function twilio(env) {
  const sid = env.TWILIO_ACCOUNT_SID;
  if (!sid || !env.TWILIO_AUTH_TOKEN) return null;
  const auth = 'Basic ' + Buffer.from(`${sid}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
  const r = await getJson(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Balance.json`, { headers: { Authorization: auth } });
  const balance = Number(r.data?.balance);
  if (!r.ok || !Number.isFinite(balance)) return { name: 'Texts and phone (Twilio)', reading: `could not be checked (${r.status})`, unchecked: true };
  return { name: 'Texts and phone (Twilio)', reading: `$${balance.toFixed(2)} left`, low: balance < TWILIO_MIN_USD };
}

async function voice(env) {
  if (!env.ELEVENLABS_API_KEY) return null;
  const r = await getJson('https://api.elevenlabs.io/v1/user/subscription', { headers: { 'xi-api-key': env.ELEVENLABS_API_KEY } });
  const left = Number(r.data?.character_limit) - Number(r.data?.character_count);
  if (!r.ok || !Number.isFinite(left)) return { name: 'AI voice (ElevenLabs)', reading: `could not be checked (${r.status})`, unchecked: true };
  return { name: 'AI voice (ElevenLabs)', reading: `${Math.round(left).toLocaleString('en-CA')} credits left`, low: left < VOICE_MIN_CREDITS };
}

// Anthropic publishes no balance, so a one-word request finds out whether it still answers.
async function claude(env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const r = await getJson('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] })
  });
  const why = String(r.data?.error?.message || '');
  const stopped = !r.ok && ([401, 402, 403].includes(r.status) || /credit balance|billing|usage limit|spend limit/i.test(why));
  if (stopped) return { name: 'Claude AI', reading: `is refusing requests: ${why.slice(0, 120) || r.status}`, low: true };
  return { name: 'Claude AI', reading: r.ok ? 'answering' : `could not be checked (${r.status})`, unchecked: !r.ok };
}

async function readAll(env = process.env) {
  const all = await Promise.all([twilio, voice, claude].map((f) => f(env).catch((e) => ({ name: f.name, reading: `could not be checked (${e.message})`, unchecked: true }))));
  return all.filter(Boolean);
}

async function readState() {
  const res = await get(STATE_PATH, { access: 'private', useCache: false });
  return res ? JSON.parse(await new Response(res.stream).text()) : null;
}

async function writeState(state) {
  await put(STATE_PATH, JSON.stringify(state), { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/json' });
}

export async function runBalanceWatch(deps = {}) {
  const { check = readAll, read = readState, write = writeState, send = notify, now = Date.now() } = deps;
  const readings = await check();
  const state = await read(); // unreadable memory throws: the run fails and the health email says so
  const warned = {};
  const due = [];
  for (const r of readings.filter((x) => x.low)) {
    const last = state?.warned?.[r.name];
    if (!last || now - last >= REPEAT_MS) due.push(r);
    else warned[r.name] = last;
  }
  const line = (r) => `${r.name}: ${r.reading}`;
  let sent = null;
  if (!state) sent = await send('Bargain Bay balance warnings are on', readings.map(line));
  else if (due.length) sent = await send('BARGAIN BAY RUNNING LOW', due.map(line));
  if (sent && !sent.sms && !sent.email) return { ok: false, error: `warning not delivered: ${sent.errors.join('; ')}`, readings };
  if (sent) for (const r of due) warned[r.name] = now;
  await write({ warned });
  console.log('balance watch:', JSON.stringify({ readings: readings.map(line), sent }));
  return { ok: true, readings, sent };
}
