// Calls the database functions (supabase/migrations) with the signed-in person's token.
// Plain fetch, no SDK, and no requests anywhere except the Supabase project in config.js.
// Every call names a business by its id; the server checks that the caller is a member.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { iso } from './model.js';
import { accessToken, SignedOutError } from './auth.js';

export class SyncError extends Error {
  /** kind: 'signedOut' | 'noAccess' | 'offline' | 'server' */
  constructor(kind, status, message) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

async function call(fn, body, timeoutMs = 20000) {
  let token;
  try {
    token = await accessToken();
  } catch (err) {
    if (err instanceof SignedOutError) throw new SyncError('signedOut', 401, err.message);
    throw new SyncError('offline', 0, err?.message || 'No connection');
  }

  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new SyncError('offline', 0, err?.message || 'No connection');
  }

  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch { /* plain text */ }
    if (message === 'not_signed_in' || res.status === 401) throw new SyncError('signedOut', res.status, message);
    if (message === 'not_a_member') throw new SyncError('noAccess', res.status, message);
    throw new SyncError('server', res.status, message);
  }
  return text ? JSON.parse(text) : null;
}

export const api = {
  createBusiness: (name, myName) => call('create_my_business', { name, my_name: myName || null }),
  myBusinesses: () => call('my_businesses', {}),
  claimWithCode: (code, myName) => call('claim_with_code', { code, my_name: myName || null }),
  acceptInvite: (token, myName) => call('accept_invite', { token, my_name: myName || null }),
  setMyName: (business, name) => call('set_my_name', { business, name }),
  leave: (business) => call('leave_business', { business }),
  deleteBusiness: (business) => call('team_delete_business', { business }),
  setBusinessName: (business, name, editedAt) =>
    call('team_set_business_name', { business, name, edited_at: iso(editedAt) }),
  setParDefaults: (business, defaults, editedAt) =>
    call('team_set_par_defaults', { business, defaults, edited_at: iso(editedAt) }),
  setSalesUnits: (business, units, editedAt) =>
    call('team_set_sales_units', { business, units, edited_at: iso(editedAt) }),
  logError: (business, context, message, agent) =>
    call('log_app_error', { business, context, message, agent }),
  pushCounts: (business, items) => call('team_push_counts', { business, items }),
  pushBeers: (business, items) => call('team_push_beers', { business, items }),
  pushAreas: (business, items) => call('team_push_areas', { business, items }),
  getSubscription: (business) => call('team_subscription', { business }),
  pull: (business, since) => call('team_pull', { business, since: since == null ? null : iso(since) }),
  /** Everything the business has, for the full export. A year of counts can be a big download, so it gets longer. */
  pullEverything: (business) => call('team_pull', { business, since: null }, 180000),
  // Team (owner only)
  members: (business) => call('team_members', { business }),
  removeMember: (business, member) => call('remove_member', { business, member }),
  getInvite: (business) => call('get_invite', { business }),
  newInvite: (business) => call('new_invite', { business }),
  turnOffInvite: (business) => call('turn_off_invite', { business }),
};

/** The business an invite link is for. Works before signing in. Returns null if the link has expired. */
export async function inviteInfo(token) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/invite_info`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new SyncError('offline', 0, err?.message || 'No connection');
  }
  if (!res.ok) throw new SyncError('server', res.status, await res.text());
  return res.json();
}
