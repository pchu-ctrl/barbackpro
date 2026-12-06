// Sign-in for everyone: Google, or a one-time code (or link) sent by email. No passwords.
// Access to a business comes from being a member of it. Plain fetch, no SDK.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import * as db from './db.js';

let session = null; // { access, refresh, expiresAt, user: { id, email } }

export async function loadSession() {
  try {
    session = (await db.get('kv', 'auth')) ?? null;
  } catch {
    session = null;
  }
  return session;
}

export const currentUser = () => session?.user ?? null;

async function saveSession(next) {
  session = next;
  try {
    await db.put('kv', 'auth', next);
  } catch {
    // Storage blocked: the sign-in lasts only until the page is closed.
  }
}

/** Emails a one-time sign-in link. The link brings the person back to this app. */
export async function sendSignInLink(email) {
  const redirect = `${location.origin}${location.pathname}`;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/otp?redirect_to=${encodeURIComponent(redirect)}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, create_user: true }),
  });
  if (!res.ok) {
    let message = 'We couldn\'t send the link. Check the address and try again.';
    try { message = (await res.json()).msg || message; } catch { /* keep the default */ }
    throw new Error(message);
  }
}

/** Where to send the person to sign in with Google. Supabase brings them back here, signed in. */
export function googleSignInUrl() {
  const redirect = `${location.origin}${location.pathname}`;
  return `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirect)}`;
}

/** If the page was opened from a sign-in link, takes the tokens from the address and saves them. */
export async function finishSignInFromUrl() {
  if (!location.hash.includes('access_token=')) return false;
  const params = new URLSearchParams(location.hash.slice(1));
  const access = params.get('access_token');
  const refresh = params.get('refresh_token');
  const expiresIn = Number(params.get('expires_in') || 3600);
  history.replaceState(null, '', location.pathname + location.search);
  if (!access) return false;

  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${access}` },
  });
  if (!res.ok) throw new Error('That sign-in link has expired. Ask for a new one.');
  const user = await res.json();
  await saveSession({
    access,
    refresh,
    expiresAt: Date.now() + expiresIn * 1000,
    user: { id: user.id, email: user.email },
  });
  return true;
}

/** Signs in with the one-time code from the sign-in email. */
export async function verifyEmailCode(email, code) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'email', email, token: String(code).replace(/\D/g, '') }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error('That code didn\'t work. Check it, or send a new one.');
  await saveSession({
    access: j.access_token,
    refresh: j.refresh_token,
    expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    user: { id: j.user?.id, email: j.user?.email ?? email },
  });
}

export class SignedOutError extends Error {}

/** A fresh access token. Throws SignedOutError if there's no sign-in or it has ended. A network failure throws a TypeError. */
export async function accessToken() {
  if (!session) throw new SignedOutError('Sign in first.');
  if (session.expiresAt - 60000 > Date.now()) return session.access;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refresh }),
  });
  if (!res.ok) {
    // A 4xx means the sign-in was revoked or has run out. Anything else: try again later.
    if (res.status >= 400 && res.status < 500) {
      await signOut();
      throw new SignedOutError('Your sign-in has ended. Sign in again.');
    }
    throw new TypeError('Sign-in server unavailable');
  }
  const j = await res.json();
  await saveSession({
    ...session,
    access: j.access_token,
    refresh: j.refresh_token,
    expiresAt: Date.now() + j.expires_in * 1000,
  });
  return session.access;
}

/** Calls a signed-in database function. Throws an Error with the server's message on failure. */
export async function userRpc(fn, body) {
  const token = await accessToken();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch { /* plain text */ }
    throw new Error(message);
  }
  return text ? JSON.parse(text) : null;
}

const BILLING_ERRORS = {
  already_subscribed: 'This business already has a paid plan. Use Manage billing to change it.',
  not_owner: 'Only the owner can manage billing. Sign in with the owner email.',
  plan_not_configured: 'Plans aren\'t set up yet. Try again later.',
  no_billing_account: 'No paid plan yet, so there is no billing to manage.',
  bad_request: 'Something went wrong. Reload the app and try again.',
};

/** Calls one of the billing functions with the owner's sign-in. Returns its JSON or throws a readable error. */
export async function ownerFunction(name, body) {
  const token = await accessToken();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message ?? BILLING_ERRORS[data.error] ?? 'Something went wrong. Try again.');
  return data;
}

export async function signOut() {
  await saveSession(null);
}
