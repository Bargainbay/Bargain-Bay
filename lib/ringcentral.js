// The few RingCentral calls delivery calling needs. RingCentral is used because
// it can put a caller NAME on a Canadian call; Twilio cannot.
// Dormant until RC_CLIENT_ID, RC_CLIENT_SECRET and RC_JWT are set.
const API = 'https://platform.ringcentral.com';

export const ringCentralKeys = () => !!(process.env.RC_CLIENT_ID && process.env.RC_CLIENT_SECRET && process.env.RC_JWT);

let _token = null;
async function token(fetchImpl) {
  if (_token && _token.until > Date.now()) return _token.value;
  const res = await fetchImpl(`${API}/restapi/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${process.env.RC_CLIENT_ID}:${process.env.RC_CLIENT_SECRET}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: process.env.RC_JWT }).toString()
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`RingCentral sign-in failed (${res.status}) ${data.error_description || ''}`);
  _token = { value: data.access_token, until: Date.now() + (Number(data.expires_in || 600) - 60) * 1000 };
  return _token.value;
}
export const forgetRingCentralToken = () => { _token = null; };

const auth = async (fetchImpl) => ({ Authorization: `Bearer ${await token(fetchImpl)}` });

// Rings `from` first, asks them to press 1, then dials `to` showing `callerId`.
export async function ringOut({ from, to, callerId }, fetchImpl = fetch) {
  const res = await fetchImpl(`${API}/restapi/v1.0/account/~/extension/~/ring-out`, {
    method: 'POST',
    headers: { ...(await auth(fetchImpl)), 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: { phoneNumber: from }, to: { phoneNumber: to }, callerId: { phoneNumber: callerId }, playPrompt: true })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`RingCentral call failed (${res.status}) ${data.message || ''}`);
  return String(data.id || '');
}

// Every voice call on the account, recorded or not.
export async function callLog(dateFrom, fetchImpl = fetch) {
  const records = [];
  for (let page = 1; page <= 8; page += 1) {
    const qs = new URLSearchParams({ dateFrom: new Date(dateFrom).toISOString(), perPage: '250', page: String(page), type: 'Voice' });
    const res = await fetchImpl(`${API}/restapi/v1.0/account/~/call-log?${qs}`, { headers: await auth(fetchImpl) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`RingCentral call log failed (${res.status}) ${data.message || ''}`);
    records.push(...(data.records || []));
    if (!data.navigation?.nextPage) break;
  }
  return records;
}

// This account records hundreds of calls a week, so follow the pages: one page
// would silently drop the older delivery calls.
export async function recordedCalls(dateFrom, fetchImpl = fetch) {
  const records = [];
  for (let page = 1; page <= 4; page += 1) {
    const qs = new URLSearchParams({ dateFrom: new Date(dateFrom).toISOString(), withRecording: 'true', perPage: '250', page: String(page), type: 'Voice' });
    const res = await fetchImpl(`${API}/restapi/v1.0/account/~/call-log?${qs}`, { headers: await auth(fetchImpl) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`RingCentral call log failed (${res.status}) ${data.message || ''}`);
    records.push(...(data.records || []));
    if (!data.navigation?.nextPage) break;
  }
  return records;
}

// One page of recorded calls between two dates, for a long look back.
export async function callLogPage({ from, to, page = 1 }, fetchImpl = fetch) {
  const qs = new URLSearchParams({ dateFrom: new Date(from).toISOString(), dateTo: new Date(to).toISOString(), withRecording: 'true', perPage: '250', page: String(page), type: 'Voice' });
  const res = await fetchImpl(`${API}/restapi/v1.0/account/~/call-log?${qs}`, { headers: await auth(fetchImpl) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`RingCentral call log failed (${res.status}) ${data.message || ''}`);
  return data;
}

// Sends a text from a number on the extension (the RingCentral app needs the SMS
// permission). ok:false is a refusal; a network error throws.
export async function sendText({ from, to, text }, fetchImpl = fetch) {
  const res = await fetchImpl(`${API}/restapi/v1.0/account/~/extension/~/sms`, {
    method: 'POST',
    headers: { ...(await auth(fetchImpl)), 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: { phoneNumber: from }, to: [{ phoneNumber: to }], text })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, status: res.status, error: data.message || '' };
  return { ok: true, id: String(data.id || '') };
}

// Texts received on the extension the keys sign in as (needs ReadMessages).
export async function inboundTexts(dateFrom, fetchImpl = fetch) {
  const records = [];
  for (let page = 1; page <= 4; page += 1) {
    const qs = new URLSearchParams({ dateFrom: new Date(dateFrom).toISOString(), messageType: 'SMS', direction: 'Inbound', perPage: '100', page: String(page) });
    const res = await fetchImpl(`${API}/restapi/v1.0/account/~/extension/~/message-store?${qs}`, { headers: await auth(fetchImpl) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`RingCentral texts failed (${res.status}) ${data.message || ''}`);
    records.push(...(data.records || []));
    if (!data.navigation?.nextPage) break;
  }
  return records;
}

// Says on the calls page whether the keys actually work, before drivers rely on
// them. Signs in and reads the call log; places no call.
export async function ringCentralStatus(fetchImpl = fetch) {
  if (!ringCentralKeys()) return null;
  try {
    await recordedCalls(Date.now() - 3600000, fetchImpl);
    return 'connected';
  } catch (e) {
    return e.message;
  }
}

export async function recordingContent(recordingId, fetchImpl = fetch) {
  return fetchImpl(`https://media.ringcentral.com/restapi/v1.0/account/~/recording/${encodeURIComponent(recordingId)}/content`,
    { headers: await auth(fetchImpl) });
}
