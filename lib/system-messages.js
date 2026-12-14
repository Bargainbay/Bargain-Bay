// The record of what the system itself texted and emailed. Until this existed an
// automation could text the owner and nothing, the Manager included, could say
// what it had sent. Never fails or delays a send beyond one insert.
import { hideCodes } from './manager-redact';

export function redactMessage(text) {
  const s = String(text || '')
    .replace(/(\/d\/)[A-Za-z0-9._-]{8,}/g, '$1[link hidden]')
    .replace(/([?&](?:t|token|code|key|sig)=)[^&\s"'<]+/gi, '$1[hidden]');
  return hideCodes(s);
}

export async function recordMessage(channel, to, { subject = null, body = null } = {}, result = {}) {
  if (!to || result?.skipped) return;
  try {
    const { hasDb, query } = await import('./db');
    if (!hasDb()) return;
    await query('INSERT INTO system_messages (channel, to_addr, subject, body, ok) VALUES ($1,$2,$3,$4,$5)', [
      channel, String(to).slice(0, 200), subject ? redactMessage(subject).slice(0, 300) : null,
      body ? redactMessage(body).slice(0, 1500) : null, result?.ok !== false]);
    if (Math.random() < 0.01) await query("DELETE FROM system_messages WHERE at < now() - interval '60 days'");
  } catch { /* a message that cannot be logged is still sent */ }
}
