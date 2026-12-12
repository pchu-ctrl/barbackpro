// BarBack Pro admin console. Read-only.
// Every number and email comes from an admin-only database function, and the database refuses any
// signed-in account that is not on its admin list. Nothing secret lives in this file: the key below
// is the public one the customer app already ships.
const SUPABASE_URL = 'https://xapesknbkuygjreldojp.supabase.co';
const SUPABASE_KEY = 'sb_publishable_SBYrnIHKDOE-8hHnsacmJQ_kfMNPXkZ';
const STORE = 'barbackpro-admin-session';

const app = document.getElementById('app');
const nav = document.getElementById('nav');

let session = loadSession();
let errorHours = 168;
let errorsRevealed = false;

// ---------- session ----------

function loadSession() {
  try { return JSON.parse(localStorage.getItem(STORE)) || null; } catch { return null; }
}

function saveSession(next) {
  session = next;
  if (next) localStorage.setItem(STORE, JSON.stringify(next));
  else localStorage.removeItem(STORE);
}

/** Picks up the tokens after the person opens the sign-in link. */
async function finishSignIn() {
  if (!location.hash.includes('access_token=')) return;
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const access = params.get('access_token');
  if (!access) return;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${access}` },
  });
  if (!res.ok) return;
  const user = await res.json();
  saveSession({
    access,
    refresh: params.get('refresh_token'),
    expiresAt: Date.now() + Number(params.get('expires_in') || 3600) * 1000,
    email: user.email,
  });
}

async function sendSignInLink(email) {
  const redirect = encodeURIComponent(location.origin + location.pathname);
  const res = await fetch(`${SUPABASE_URL}/auth/v1/otp?redirect_to=${redirect}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, create_user: false }),
  });
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = j.msg || j.message || ''; } catch { /* no details */ }
    throw new Error(res.status === 429
      ? 'A code was sent recently. Use that one, or wait a minute and send a new one.'
      : `We couldn't send a sign-in email to that address.${detail ? ` (${detail})` : ''}`);
  }
}

/** Signs in with the code from the sign-in email. */
async function verifyEmailCode(email, code) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'email', email, token: String(code).replace(/\D/g, '') }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw new Error('That code didn\'t work. Check it, or send a new one.');
  saveSession({
    access: j.access_token,
    refresh: j.refresh_token,
    expiresAt: Date.now() + (j.expires_in ?? 3600) * 1000,
    email: j.user?.email ?? email,
  });
}

class SignInNeeded extends Error {}

async function accessToken() {
  if (!session) throw new SignInNeeded('Sign in first.');
  if (Date.now() < session.expiresAt - 60_000) return session.access;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refresh }),
  });
  if (!res.ok) { saveSession(null); throw new SignInNeeded('Your sign-in ended. Sign in again.'); }
  const j = await res.json();
  saveSession({
    access: j.access_token,
    refresh: j.refresh_token,
    expiresAt: Date.now() + j.expires_in * 1000,
    email: session.email,
  });
  return session.access;
}

function signOut() {
  saveSession(null);
  route();
}

// ---------- data ----------

async function rpc(fn, body = {}) {
  const token = await accessToken();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text;
    try { message = JSON.parse(text).message ?? text; } catch { /* plain text */ }
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

// ---------- DOM helpers (no innerHTML: text is always set as text) ----------

function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.setAttribute('style', value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function setView(...nodes) {
  app.replaceChildren(...nodes.flat().filter(Boolean));
}

function table(headers, rows, { numeric = [] } = {}) {
  return el('div', { class: 'wrapx' },
    el('table', {},
      el('thead', {}, el('tr', {}, headers.map((h, i) =>
        el('th', { class: numeric.includes(i) ? 'num' : '' }, h)))),
      el('tbody', {}, rows)));
}

function fmt(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function ago(iso) {
  if (!iso) return 'Never';
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function statusBadge(status) {
  const label = { trialing: 'Trial', active: 'Paid', locked: 'Locked' }[status] ?? status ?? '—';
  return el('span', { class: `badge ${status ?? ''}` }, label);
}

function tile(label, value, warn = false) {
  return el('div', { class: `tile ${warn ? 'warn' : ''}` }, el('b', {}, String(value ?? 0)), el('span', { class: 'muted small' }, label));
}

function notice(message, ok = false) {
  return el('div', { class: `notice ${ok ? 'ok' : ''}` }, message);
}

/** Runs an action from a button. Sign-in and permission problems get their own message. */
async function act(fn) {
  try { await fn(); } catch (err) { handleError(err); }
}

function handleError(err) {
  if (err instanceof SignInNeeded) return showSignIn(err.message);
  if (err.status === 403 || /not_admin/.test(err.message)) {
    return setView(h1('Not an admin'), notice('This account isn\'t on the admin list. Ask the owner to add it.'));
  }
  setView(h1('Something went wrong'), notice(err.message || 'Please try again.'));
}

function h1(text) { return el('h1', {}, text); }
function h2(text) { return el('h2', {}, text); }

// ---------- nav and sign-in ----------

function drawNav(active) {
  if (!session) { nav.replaceChildren(); return; }
  const tabs = [['overview', 'Overview'], ['businesses', 'Businesses'], ['errors', 'Errors']];
  nav.replaceChildren(
    ...tabs.map(([key, label]) =>
      el('a', { href: `#${key}`, class: active === key ? 'on' : '' }, label)),
    el('button', { onclick: signOut, class: 'small' }, 'Sign out'),
  );
}

function showSignIn(message) {
  drawNav(null);
  const email = el('input', { type: 'email', placeholder: 'Your sign-in email', required: true, autocomplete: 'email' });
  const status = el('p', { class: 'muted' }, 'We\'ll email you a sign-in code.');
  const send = el('button', { class: 'primary', type: 'submit' }, 'Send code');
  const form = el('form', { class: 'inline', onsubmit: async (e) => {
    e.preventDefault();
    const address = email.value.trim();
    send.disabled = true;
    send.textContent = 'Sending…';
    try {
      await sendSignInLink(address);
      showCodeEntry(address);
    } catch (err) {
      status.textContent = err.message;
      send.disabled = false;
      send.textContent = 'Send code';
    }
  } },
    email,
    send);
  // Already have a code from an earlier email? Go straight to entering it.
  const haveCode = el('button', { type: 'button', onclick: () => {
    if (!email.reportValidity()) return;
    showCodeEntry(email.value.trim(), true);
  } }, 'I already have a code');
  setView(h1('Admin sign-in'), message ? notice(message) : null, status, form, el('p', {}, haveCode));
  email.focus();
}

function showCodeEntry(address, earlier = false) {
  const code = el('input', {
    type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code',
    placeholder: 'Code from the email', required: true, maxlength: 12,
  });
  const status = el('p', { class: 'muted' }, earlier
    ? `Enter the latest code sent to ${address}.`
    : `We sent a code to ${address}. Enter it here.`);
  const verify = el('button', { class: 'primary', type: 'submit' }, 'Sign in');
  const form = el('form', { class: 'inline', onsubmit: async (e) => {
    e.preventDefault();
    verify.disabled = true;
    try {
      await verifyEmailCode(address, code.value);
      history.replaceState(null, '', `${location.pathname}#overview`);
      await route();
    } catch (err) {
      status.textContent = err.message;
      verify.disabled = false;
    }
  } },
    code,
    verify);
  const back = el('button', { type: 'button', onclick: () => showSignIn() }, 'Use a different email');
  setView(h1('Admin sign-in'), status, form, el('p', {}, back));
  code.focus();
}

// ---------- views ----------

// Monthly list prices. Yearly plans are counted at their monthly price (the database doesn't store which).
const PLAN_PRICES = { starter: 10, unlimited: 25 };
const money = (n) => '$' + n.toLocaleString('en-US');

/**
 * Estimated monthly revenue: each paying business at its plan's monthly price.
 * "Paying" means it has a Stripe subscription; active businesses without one were grandfathered in for free.
 */
function revenueEstimate(list) {
  const knowsPaying = list.some((b) => b.paying !== undefined);
  const plans = { starter: 0, unlimited: 0 };
  let free = 0;
  let trials = 0;
  for (const b of list) {
    if (b.status === 'trialing') { trials += 1; continue; }
    if (b.status !== 'active') continue;
    if (knowsPaying && !b.paying) { free += 1; continue; }
    if (b.plan in plans) plans[b.plan] += 1;
  }
  const total = Object.entries(plans).reduce((n, [p, c]) => n + c * PLAN_PRICES[p], 0);
  return { total, plans, free, trials, knowsPaying };
}

function revenueLines(r) {
  const parts = Object.entries(r.plans).map(([p, c]) =>
    `${p === 'starter' ? 'Starter' : 'Unlimited'}: ${c} × ${money(PLAN_PRICES[p])} = ${money(c * PLAN_PRICES[p])}`);
  const notes = [];
  if (r.free) notes.push(`${r.free} free (grandfathered, no Stripe) not counted`);
  if (r.trials) notes.push(`${r.trials} on trial, worth ${money(r.trials * PLAN_PRICES.starter)} to ${money(r.trials * PLAN_PRICES.unlimited)} a month if they all convert`);
  if (!r.knowsPaying) notes.push('Free grandfathered businesses are counted until the admin database update is run');
  notes.push('Yearly plans are counted at the monthly price');
  return [el('p', {}, parts.join(' · ')), el('p', { class: 'muted small' }, notes.join('. ') + '.')];
}

async function showOverview() {
  drawNav('overview');
  const [d, list] = await Promise.all([rpc('admin_overview'), rpc('admin_businesses')]);
  const rev = revenueEstimate(list);
  const days = [...d.signups].reverse(); // newest first
  const peak = Math.max(1, ...d.signups.map((x) => x.accounts + x.businesses));
  setView(
    h1('Overview'),
    el('p', { class: 'muted small' }, `Updated ${fmt(d.server_time)}`),
    el('div', { class: 'tiles' },
      tile('Est. monthly revenue', money(rev.total)),
      tile('Accounts', d.accounts),
      tile('Businesses', d.businesses),
      tile('Active businesses, 7 days', d.active_businesses_7d),
      tile('Active businesses, 30 days', d.active_businesses_30d),
      tile('Active people, 7 days', d.active_accounts_7d),
      tile('Errors, last 24 hours', d.errors_24h, d.errors_24h > 0),
      tile('Errors, last 7 days', d.errors_7d, d.errors_7d > 0)),
    h2('Subscriptions'),
    el('p', {},
      ['trialing', 'active', 'locked'].map((k) => el('span', { style: 'margin-right:16px' },
        statusBadge(k), ` ${d.statuses?.[k] ?? 0}`))),
    h2('Estimated monthly revenue'),
    ...revenueLines(rev),
    h2('Last 30 days'),
    table(['Day', 'New accounts', 'New businesses', ''],
      days.map((x) => el('tr', {},
        el('td', {}, x.day),
        el('td', { class: 'num' }, x.accounts),
        el('td', { class: 'num' }, x.businesses),
        el('td', { style: 'width:40%' }, el('div', { class: 'bar', style: `width:${Math.round(((x.accounts + x.businesses) / peak) * 100)}%` })))),
      { numeric: [1, 2] }));
}

async function showBusinesses() {
  drawNav('businesses');
  const list = await rpc('admin_businesses');
  const search = el('input', { type: 'search', placeholder: 'Filter by business name' });
  const body = el('tbody');
  const row = (b) => el('tr', { class: 'click', onclick: () => { location.hash = `business/${b.id}`; } },
    el('td', {}, b.name || el('span', { class: 'muted' }, 'Unnamed')),
    el('td', {}, statusBadge(b.status)),
    el('td', {}, b.plan ?? '—'),
    el('td', { class: 'num' }, b.members),
    el('td', {}, ago(b.last_seen)),
    el('td', { class: 'num' }, b.errors_7d),
    el('td', {}, fmt(b.created_at)));
  const fill = () => {
    const q = search.value.trim().toLowerCase();
    body.replaceChildren(...list.filter((b) => !q || (b.name || '').toLowerCase().includes(q)).map(row));
  };
  search.addEventListener('input', fill);
  fill();
  setView(
    h1(`Businesses (${list.length})`),
    el('form', { class: 'inline', onsubmit: (e) => e.preventDefault() }, search),
    el('div', { class: 'wrapx' },
      el('table', {},
        el('thead', {}, el('tr', {}, ['Business', 'Status', 'Plan', 'People', 'Last used', 'Errors, 7 days', 'Created']
          .map((h, i) => el('th', { class: i === 3 || i === 5 ? 'num' : '' }, h)))),
        body)));
}

async function showDetail(id, reveal = false) {
  drawNav('businesses');
  const d = await rpc('admin_business_detail', { business: id, reveal });
  if (!d) return setView(el('p', {}, el('a', { href: '#businesses' }, '← All businesses')), h1('Business not found'));
  const trial = d.trial_ends_at ? ` · trial ends ${fmt(d.trial_ends_at)}` : '';
  setView(
    el('p', {}, el('a', { href: '#businesses' }, '← All businesses')),
    h1(d.name || 'Unnamed business'),
    el('p', { class: 'muted' }, statusBadge(d.status), ` Plan ${d.plan ?? '—'}${trial} · Created ${fmt(d.created_at)}`),
    h2('People'),
    reveal
      ? el('p', { class: 'muted small' }, 'Emails are shown. This view was recorded.')
      : el('button', { onclick: () => act(() => showDetail(id, true)) }, 'Show emails'),
    table(['Name', 'Role', 'Joined', 'Last used', ...(reveal ? ['Email'] : [])],
      d.members.map((m) => el('tr', {},
        el('td', {}, m.name ?? '—'),
        el('td', {}, m.role),
        el('td', {}, fmt(m.joined_at)),
        el('td', {}, ago(m.last_seen_at)),
        reveal ? el('td', {}, m.email ?? '—') : null))),
    h2('Recent errors'),
    d.errors.length ? errorTable(d.errors, false) : el('p', { class: 'muted' }, 'No errors logged for this business.'));
}

function errorTable(list, showBusiness) {
  return table(['When', ...(showBusiness ? ['Business'] : []), 'Where', 'Message', 'Agent', ...(showBusiness ? ['Account'] : [])],
    list.map((e) => el('tr', {},
      el('td', {}, fmt(e.created_at)),
      showBusiness ? el('td', {}, e.business_id ? el('a', { href: `#business/${e.business_id}` }, e.business || 'Unnamed') : '—') : null,
      el('td', {}, e.context),
      el('td', { class: 'msg' }, e.message),
      el('td', { class: 'small muted' }, e.agent ?? ''),
      showBusiness ? el('td', {}, e.account ?? '—') : null)));
}

async function showErrors() {
  drawNav('errors');
  const list = await rpc('admin_errors', { hours: errorHours, reveal: errorsRevealed });
  const pick = el('select', { onchange: (e) => { errorHours = Number(e.target.value); act(showErrors); } },
    [[24, 'Last 24 hours'], [168, 'Last 7 days'], [720, 'Last 30 days']].map(([v, label]) =>
      el('option', { value: v, selected: v === errorHours ? true : null }, label)));
  setView(
    h1(`Errors (${list.length})`),
    el('form', { class: 'inline', onsubmit: (e) => e.preventDefault() },
      pick,
      errorsRevealed
        ? el('span', { class: 'muted small' }, 'Accounts are shown. Viewing them is recorded.')
        : el('button', { onclick: () => { errorsRevealed = true; act(showErrors); } }, 'Show accounts')),
    list.length ? errorTable(list, true) : el('p', { class: 'muted' }, 'No errors in this period.'));
}

// ---------- routing ----------

async function route() {
  const hash = location.hash.slice(1) || 'overview';
  if (!hash.startsWith('errors')) errorsRevealed = false;
  if (!session) return showSignIn();
  try {
    if (hash.startsWith('business/')) return await showDetail(hash.slice('business/'.length));
    if (hash === 'businesses') return await showBusinesses();
    if (hash === 'errors') return await showErrors();
    return await showOverview();
  } catch (err) {
    handleError(err);
  }
}

window.addEventListener('hashchange', () => { act(route); });

(async () => {
  try { await finishSignIn(); } catch { saveSession(null); }
  await route();
})();
