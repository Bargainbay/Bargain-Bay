// Email + password auth. bcryptjs for hashing, jose (HS256 JWT) for the
// session token, stored in the httpOnly 'bb_session' cookie for 30 days.
import { SignJWT, jwtVerify } from 'jose';
import { hasGrantedRole, refreshStaff } from './staff';
import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { hasDb, query } from './db';

export const SESSION_COOKIE = 'bb_session';

function secretKey() {
  const secret = process.env.AUTH_SECRET;
  // In production a real secret is mandatory: the dev fallback is public (it
  // lives in this repo), so signing sessions with it would let anyone forge a
  // login — including an admin one. Fail loudly instead of running insecure.
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('AUTH_SECRET is not set — refusing to sign sessions with the public dev fallback in production.');
    }
    return new TextEncoder().encode('bb-dev-secret-change-me'); // local dev / build only
  }
  return new TextEncoder().encode(secret);
}

// --- Session revocation (token_version) ------------------------------------
// Sessions are stateless JWTs, so to make logout / password-change actually
// revoke them, each user row carries a token_version that's embedded in the
// JWT. If the live DB version has moved past the token's, the token is revoked.
// The column self-provisions, so this works without a manual migration.
let _authSchema = null;
function ensureAuthSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!_authSchema) {
    _authSchema = query('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version int NOT NULL DEFAULT 0')
      .catch((e) => { _authSchema = null; throw e; });
  }
  return _authSchema;
}

async function currentTokenVersion(userId) {
  try {
    await ensureAuthSchema();
    const { rows } = await query('SELECT token_version FROM users WHERE id = $1', [userId]);
    return rows.length ? (Number(rows[0].token_version) || 0) : null;
  } catch (e) {
    // Fail open: a DB hiccup must not log everyone out. The JWT is still
    // cryptographically valid; revocation is defense-in-depth.
    console.error('token_version read failed (allowing session)', e.message);
    return null;
  }
}

// Invalidate all of a user's existing sessions (logout-everywhere / on password change).
export async function bumpTokenVersion(userId) {
  if (!hasDb() || !userId) return;
  try {
    await ensureAuthSchema();
    await query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [userId]);
  } catch (e) {
    console.error('token_version bump failed', e.message);
  }
}

// --- Password reset (forgot password) ---------------------------------------
// Short-lived JWT bound to the user's CURRENT token_version. Resetting bumps
// the version, so a used link (and every other outstanding link and session)
// dies immediately — single-use without storing anything.
export async function createPasswordResetToken(userId, { expires = '1h' } = {}) {
  const tv = (await currentTokenVersion(userId)) ?? 0;
  return new SignJWT({ purpose: 'pwreset', tv })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(secretKey());
}

// Returns { userId } for a valid, unexpired, unused reset token; null otherwise.
export async function verifyPasswordResetToken(token) {
  try {
    const { payload } = await jwtVerify(String(token || ''), secretKey());
    if (payload.purpose !== 'pwreset' || !payload.sub) return null;
    const userId = Number(payload.sub);
    const tv = await currentTokenVersion(userId);
    if (tv != null && tv !== (Number(payload.tv) || 0)) return null; // already used / revoked
    return { userId };
  } catch { return null; }
}

export function hashPassword(password) {
  return bcrypt.hash(password, 10);
}

export function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

// A driver signs in by tapping a texted link on their phone and is never asked
// again — so their session outlives the 30-day default. Everything else keeps it.
export const DRIVER_SESSION_DAYS = 180;

export async function createSessionToken(user, { days = 30 } = {}) {
  // Embed the user's current token_version so a later logout / password-change
  // (which bumps it) invalidates this token. Read it live at sign time so the
  // token always matches, regardless of what the caller passed.
  let tv = typeof user?.token_version === 'number' ? user.token_version : 0;
  if (hasDb() && user?.id && typeof user?.token_version !== 'number') {
    const v = await currentTokenVersion(user.id);
    if (v != null) tv = v;
  }
  return new SignJWT({ email: user.email, name: user.name || '', tv })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime(`${Math.max(1, Number(days) || 30) * 24 * 60 * 60}s`)
    .sign(secretKey());
}

export function sessionCookieOptions({ days = 30 } = {}) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: Math.max(1, Number(days) || 30) * 24 * 60 * 60
  };
}

// Read + verify the session cookie. Returns { userId, email, name } or null.
// Works in server components and route handlers.
export async function getSession() {
  try {
    const cookieStore = await cookies();
    return await sessionFromToken(cookieStore.get(SESSION_COOKIE)?.value);
  } catch {
    return null;
  }
}

// The same session, carried as `Authorization: Bearer <token>` instead of a
// cookie. A native app has no cookie jar it can be trusted to keep, so it holds
// the token itself — the SAME signed token, the same expiry and the same
// token_version revocation, so logging out on the web still signs the phone out.
// The header wins when both are present: an app that sends one means it.
export async function getRequestSession(req) {
  const header = req?.headers?.get?.('authorization') || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (m) return sessionFromToken(m[1].trim());
  return getSession();
}

async function sessionFromToken(token) {
  try {
    if (!token) return null;
    const { payload } = await jwtVerify(token, secretKey(), { algorithms: ['HS256'] });
    const session = { userId: Number(payload.sub), email: payload.email, name: payload.name || '' };
    // Revocation: reject tokens issued before the user's current token_version
    // (bumped on logout / password change). Only runs for an already-valid token,
    // so anonymous traffic never hits the DB. Fail-open on DB error.
    if (hasDb() && session.userId) {
      const current = await currentTokenVersion(session.userId);
      if (current != null && current !== (Number(payload.tv) || 0)) return null;
    }
    // WAIT for the staff grants to be loaded before anybody asks "is this person a rep / sales / admin?".
    // isAdmin / isSales / isSalesRep are synchronous and read a per-instance cache (lib/staff.js). On a cold
    // or stale instance that cache is empty or old for the first request, so a rep granted in the TABLE
    // (not in the env lists) was refused with "Not authorized", a 404 or a 403, and was let in on the next
    // click when a warm instance answered. Every role check follows a session read, so loading here, awaited,
    // makes the answer correct on the first request. It is one query per instance per STAFF_TTL_MS, a no-op
    // otherwise, and it never throws (a failed read keeps the last good cache).
    await refreshStaff().catch(() => {});
    await import('./manager-third-risk').then((m) => m.noteAccessSeen(session.email)).catch(() => {});
    return session;
  } catch {
    return null;
  }
}

function emailList(envValue) {
  return (envValue || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// ADMIN_EMAILS FIRST, ALWAYS, AND SYNCHRONOUSLY.
//
// The environment list is checked before the database and never depends on it,
// which is what guarantees the owner can get in when something has gone wrong
// with the grants table — including to fix the grants table. `staff_access` is
// a SECOND way in, never the only way in. See lib/staff.js for why these stayed
// synchronous: 101 call sites, and an unawaited `isAdmin()` returns a Promise,
// which is truthy, so a single missed `await` would be a silent authorisation
// bypass that reads like working code.
export function isAdmin(session) {
  if (!session?.email) return false;
  const email = session.email.toLowerCase();
  if (emailList(process.env.ADMIN_EMAILS).includes(email)) return true;
  return hasGrantedRole(email, 'admin');
}

// Sales associates: SALES_EMAILS (comma-separated), same shape as ADMIN_EMAILS,
// plus a 'sales' grant in staff_access. They get the selling surfaces only —
// sales dashboard, quotes, invoices — and never see cost/profit, payroll,
// financial, marketing, or operations.
// An admin is implicitly sales too, so admin checks never regress.
export function isSales(session) {
  if (!session?.email) return false;
  if (isAdmin(session)) return true;
  const email = session.email.toLowerCase();
  if (emailList(process.env.SALES_EMAILS).includes(email)) return true;
  if (isSalesRep(session)) return true;
  return hasGrantedRole(email, 'sales');
}

// The business-development rep (the Sales Hub at /sales): SALES_REP_EMAILS or a
// 'sales_rep' grant. A rep is also `isSales`, so the shared selling pages (quotes,
// invoices, orders) open to them. They are NOT admin.
//
// This is deliberately its own role and not "sales with cost": a plain sales
// associate stays cost-blind. Whether somebody may be shown a unit's COST is
// `canSeeCost`, which is the one place that is decided.
export function isSalesRep(session) {
  if (!session?.email) return false;
  const email = session.email.toLowerCase();
  if (emailList(process.env.SALES_REP_EMAILS).includes(email)) return true;
  return hasGrantedRole(email, 'sales_rep');
}

// Every sales login may see unit cost (owner decision, 2026-11-30; it used to be admins
// and the business-development rep only). Customers, members and everyone else never do.
// Synchronous, like every check here.
export function canSeeCost(session) {
  return isStaff(session);
}

// True for any back-office user (admin OR sales). Use to gate the shared
// selling pages; use isAdmin for everything money-sensitive beyond selling.
export function isStaff(session) {
  return isAdmin(session) || isSales(session);
}

// The bookkeeping surfaces: the P&L, the expense ledger, the HST remittance, the
// records an accountant is brought in to work through. Admins always; a granted
// accountant as well.
//
// ASYNC, unlike isAdmin/isSales — accountant access lives in the database so it
// can be given and taken away without a deploy, which is the whole point of it.
// Import from ./accountants here rather than the other way round: that module
// imports normalizeEmail from this one.
export async function canKeepBooks(session) {
  if (isAdmin(session)) return true;
  const { isAccountant } = await import('./accountants');
  return isAccountant(session);
}

export function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

export function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}
