// Calls the database functions (supabase/migrations). Plain fetch, no SDK, and no
// requests anywhere except the Supabase project in config.js.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { iso } from './model.js';

export class SyncError extends Error {
  /** kind: 'invalidCode' | 'offline' | 'server' */
  constructor(kind, status, message) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

async function call(fn, body) {
  let res;
  try {
    res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    throw new SyncError('offline', 0, err?.message || 'No connection');
  }

  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try {
      const problem = JSON.parse(text);
      message = problem.message ?? text;
      if (message === 'invalid_code') throw new SyncError('invalidCode', res.status, message);
    } catch (err) {
      if (err instanceof SyncError) throw err;
    }
    throw new SyncError('server', res.status, message);
  }
  return text ? JSON.parse(text) : null;
}

export const api = {
  createBusiness: (code) => call('create_business', { code }),
  verify: (code) => call('verify_code', { code }),
  rotate: (oldCode, newCode) => call('rotate_code', { old_code: oldCode, new_code: newCode }),
  deleteBusiness: (code) => call('delete_business', { code }),
  setBusinessName: (code, name, editedAt) =>
    call('set_business_name', { code, name, edited_at: iso(editedAt) }),
  pushCounts: (code, items) => call('push_counts', { code, items }),
  pushBeers: (code, items) => call('push_beers', { code, items }),
  pushAreas: (code, items) => call('push_areas', { code, items }),
  getSubscription: (code) => call('get_subscription', { code }),
  pull: (code, since) => call('pull_changes', { code, since: since == null ? null : iso(since) }),
};
