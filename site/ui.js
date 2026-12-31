// Every screen. Text from users is always added as text (never as HTML).
import {
  SESSION_AREAS, AREAS, UNITS, SECTIONS, SECTION_ORDER, sectionUnits, unitsForArea, tallyTotal, tallyIsEmpty, roundQty, fmtQty,
  isPourSection, POUR_SECTIONS, DEFAULT_SALES_UNITS, MAX_SALES_UNITS, BOTTLE_SIZES, DEFAULT_BOTTLE_ML,
  localDay, addDays, dayFromString, cleanText,
} from './model.js';
import { MAX_BUSINESS_NAME, MAX_PERSON_NAME } from './config.js';
import { dayReport, buildWorkbook } from './report.js';
import { buildFullExport } from './export.js';
import { readBeerNames, planImport } from './importer.js';
import { STATUS, MembershipError } from './sync.js';
import { SyncError, api, inviteInfo } from './api.js';
import { currentUser, sendSignInLink, verifyEmailCode, finishSignInFromUrl, signOut, ownerFunction, googleSignInUrl } from './auth.js';
import { reportData, dayRange, firstCountDay, bestSellers, biggestVariances, pieChart, varianceBars, dailyBars, onHand } from './reports.js';

const ctx = { store: null, engine: null };
const ui = {
  view: 'home',            // home | name | setup | created | join | invite | signin | needsinvite | pick | count | beers | reports | areas | business
  day: localDay(),
  session: new Date().getHours() < 15 ? 'am' : 'pm',
  area: 'kegRoom',
  error: '',
  editingBeer: null,
  focus: null,
  pendingRender: false,
  nameSheetOpen: false,
  saveFailed: false,
  creating: false,        // true while a new business is being created
  notice: '',             // a one-off message on the welcome screen
  auth: { email: '', sent: false, error: '', intro: '' },  // the sign-in form
  inviteInfo: null,       // { name } of the invite being joined, false if expired, null while loading
  businesses: [],         // every business the signed-in person belongs to
  team: null,             // { members, invite, loading, error } for the owner's Team card
  collapsed: new Set(),   // sections folded up on the count screen
  productSort: 'manual',  // Products page order: manual (drag), A–Z or par
  drawer: false,          // sidebar open
  addSection: 'beer',     // section new beers are added to
  report: { preset: 'last7', from: null, to: null, pending: null, open: false, month: null, lastClick: null, section: null, dailyDays: 21 },
};

const $ = (sel) => document.querySelector(sel);
const SVG_NS = 'http://www.w3.org/2000/svg';

// MARK: - DOM helper

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled') node[k] = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const ICON_PATHS = {
  dots: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  download: ['M12 3v12', 'M7 10l5 5 5-5', 'M5 21h14'],
  back: ['M15 18l-6-6 6-6'],
  next: ['M9 18l6-6-6-6'],
  prev: ['M15 18l-6-6 6-6'],
  up: ['M18 15l-6-6-6 6'],
  down: ['M6 9l6 6 6-6'],
  x: ['M18 6L6 18', 'M6 6l12 12'],
  copy: ['M9 9h11v11H9z', 'M5 15V5h10'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
};

export function icon(name, size = 20) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', name === 'dots' ? '3' : name === 'check' ? '2.25' : '1.6');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'icon');
  for (const d of ICON_PATHS[name] ?? []) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
}

// MARK: - Mounting, rendering

const PENDING_KEY = 'bbp-pending-business';
const readPending = () => { try { return localStorage.getItem(PENDING_KEY); } catch { return null; } };
const writePending = (name) => { try { localStorage.setItem(PENDING_KEY, name); } catch { /* private mode */ } };
const clearPending = () => { try { localStorage.removeItem(PENDING_KEY); } catch { /* private mode */ } };

/** Creates the business (the trial starts now, and the signed-in person owns it) and its first invite link. */
async function startTrial(name) {
  await ctx.engine.createBusiness(name);
  try {
    ui.team = { members: [], invite: await api.newInvite(ctx.store.state.businessId), loaded: false };
  } catch {
    ui.team = null; // The Team card can make one later.
  }
}

const SETUP_STEPS = [
  'Creating your business',
  'Starting your 30-day free trial',
  'Making you the owner',
  'Creating your invite link',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Creates the business on a calm checklist screen instead of jumping straight to the code.
 * The real work runs at once; each step is shown for a moment so the person sees what happened.
 * Returns true when the business was created.
 */
async function runSetup(name) {
  ui.setup = { name, done: 0 };
  ui.creating = true;
  ui.error = '';
  ui.view = 'setup';
  render();
  const work = startTrial(name);
  work.catch(() => {}); // Handled below; stops an unhandled-rejection warning while the steps play.
  const pause = reducedMotion() ? 120 : 650;
  try {
    for (let i = 0; i < SETUP_STEPS.length; i++) {
      await sleep(pause);
      if (i === 1) await work; // The trial, the owner and the link exist once this returns.
      ui.setup.done = i + 1;
      render();
    }
    await sleep(pause);
    ui.setup.ready = true;
    render();
    return true;
  } catch (err) {
    ui.error = err instanceof SyncError && err.kind === 'offline'
      ? 'No connection. Connect to the internet to create a business.'
      : `Couldn't create the business. ${messageFor(err)}`;
    ui.setup = null;
    ui.view = 'name';
    render();
    return false;
  } finally {
    ui.creating = false;
  }
}

function setupScreen() {
  const s = ui.setup ?? { name: '', done: SETUP_STEPS.length, ready: true };
  const row = (label, i) => {
    const state = i < s.done ? 'done' : i === s.done ? 'active' : 'todo';
    return h('li', { class: `setup-step ${state}${i === s.done - 1 && !s.ready ? ' just' : ''}` },
      h('span', { class: 'setup-mark', 'aria-hidden': 'true' }, state === 'done' ? icon('check', 14) : null),
      h('span', {}, label));
  };
  return screen(
    h('section', { class: 'setup' },
      h('p', { class: 'setup-kicker' }, s.ready ? 'All set' : 'Setting up'),
      h('h2', { class: 'big-title' }, s.name || 'Your business'),
      h('ol', { class: 'setup-list', 'aria-live': 'polite' }, ...SETUP_STEPS.map(row)),
      s.ready
        ? h('div', { class: 'setup-done' },
          h('p', { class: 'muted' }, 'Your trial runs for 30 days. No card needed until you choose a plan.'),
          h('button', { class: 'btn primary big', onclick: () => go('created') }, 'Continue'))
        : null),
  );
}

/** Owners see how long the trial has left, at the bottom of the side panel. Not shown to the team. */
function trialNote() {
  const sub = ctx.engine?.subscription;
  if (!ctx.engine?.isMember || !ctx.engine.isOwner) return null;
  if (!sub || sub.status !== 'trialing' || !sub.trial_ends_at) return null;
  const days = Math.max(0, Math.ceil((new Date(sub.trial_ends_at) - new Date()) / 86400000));
  return h('button', { class: 'trial-note', onclick: () => go('business') },
    h('span', {}, `Free trial: ${days} day${days === 1 ? '' : 's'} left`),
    h('small', {}, 'Choose a plan'));
}

const INVITE_KEY = 'bbp-pending-invite';
const readInviteToken = () => { try { return localStorage.getItem(INVITE_KEY); } catch { return null; } };
const writeInviteToken = (t) => { try { localStorage.setItem(INVITE_KEY, t); } catch { /* private mode */ } };
const clearInviteToken = () => { try { localStorage.removeItem(INVITE_KEY); } catch { /* private mode */ } };

/** The token in an invite link: https://app…/#invite=TOKEN (the part after # never reaches a server). */
function tokenFromLink(text) {
  const m = String(text ?? '').match(/invite=([A-Za-z0-9_-]{24,64})/);
  return m ? m[1] : null;
}

function inviteLink(token) {
  return `${location.origin}${location.pathname}#invite=${token}`;
}

const homeView = () => (isDesktop() ? 'reports' : 'count');

/**
 * Where to go once someone is signed in: an invite they opened, a business they asked to start,
 * the business already on this device, or the businesses they belong to.
 */
async function afterSignIn() {
  const { engine, store } = ctx;
  if (!currentUser()) return;
  if (readInviteToken()) {
    ui.view = 'invite';
    // Already gave a name before signing in: join straight away.
    if (store.state.userName) await joinWithInvite();
    return;
  }
  const pending = readPending();
  if (pending && !engine.isMember) {
    clearPending();
    await runSetup(pending);
    return;
  }
  if (engine.isMember) {
    ui.view = homeView();
    await engine.syncNow(); // An old code device claims its business here, or learns it needs an invite.
    if (engine.status === STATUS.NO_ACCESS) ui.view = 'needsinvite';
    return;
  }
  try {
    ui.businesses = (await api.myBusinesses()) ?? [];
  } catch (err) {
    ui.notice = messageFor(err);
    ui.view = 'home';
    return;
  }
  if (ui.businesses.length === 1) {
    await engine.openBusiness(ui.businesses[0]);
    ui.view = homeView();
  } else if (ui.businesses.length > 1) {
    ui.view = 'pick';
  } else {
    ui.notice = 'You\'re signed in, but not on a team yet. Open the invite link from your owner, or start a free trial.';
    ui.view = 'home';
  }
}

/** Joins the team from the saved invite link, then opens the count screen. */
async function joinWithInvite() {
  const token = readInviteToken();
  if (!token) return;
  try {
    await ctx.engine.acceptInvite(token);
    clearInviteToken();
    ui.inviteInfo = null;
    ui.error = '';
    ui.view = homeView();
  } catch (err) {
    ui.view = 'invite';
    ui.error = messageFor(err);
    if (/invite_expired/.test(err.message)) {
      clearInviteToken();
      ui.inviteInfo = false;
    }
  }
}

export async function init({ store, engine }) {
  ctx.store = store;
  ctx.engine = engine;
  ui.collapsed = loadCollapsed();
  ui.view = engine.isMember ? homeView() : 'home';

  // An invite link: keep its token through sign-in (Google sends the page away and back).
  const hash = location.hash;
  const token = tokenFromLink(hash);
  if (token || /^#join=/.test(hash)) history.replaceState(null, '', location.pathname + location.search);
  if (token) {
    writeInviteToken(token);
    ui.inviteInfo = null;
    ui.view = 'invite';
  } else if (/^#join=/.test(hash) && !engine.isMember) {
    ui.notice = 'That invite link is from before sign-in and no longer works. Ask the owner for a new one.';
  } else if (readInviteToken() && !currentUser()) {
    ui.view = 'invite';
  }

  store.subscribe(refresh);
  window.matchMedia('(min-width: 900px)').addEventListener('change', () => render());
  engine.subscribe(() => {
    if (engine.notice) {
      ui.notice = engine.notice;
      engine.notice = null;
      ui.view = 'home';
    }
    refresh();
  });
  store.onError = () => {
    ui.saveFailed = true;
    refresh();
  };

  document.addEventListener('focusout', () => {
    if (ui.pendingRender) {
      ui.pendingRender = false;
      setTimeout(render, 0);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSheet(true);
  });
  $('#sheet').addEventListener('click', (e) => {
    if (e.target.id === 'sheet') closeSheet(true);
  });

  render();
  try {
    if (await finishSignInFromUrl()) await afterSignIn();
    // Signed in, but this device has no business (signed out of one, or set up elsewhere): find theirs.
    else if (currentUser() && !engine.isMember && ui.view === 'home') await afterSignIn();
  } catch (err) {
    ui.auth.error = err.message;
    ui.view = 'signin';
  }
  render();
}

/** Re-renders, but waits while a text box on the page has focus so typing isn't lost. */
function refresh() {
  const a = document.activeElement;
  if (a?.tagName === 'INPUT' && $('#app').contains(a)) {
    ui.pendingRender = true;
    return;
  }
  render();
}

function go(view) {
  ui.view = view;
  ui.error = '';
  ui.editingBeer = null;
  render();
}

let lastScreenKey = null;

function render() {
  const { store, engine } = ctx;
  const member = engine.isMember;
  if (!member && ['count', 'beers', 'business', 'reports', 'areas', 'needsinvite'].includes(ui.view)) ui.view = 'home';
  if (member && !ui.creating && ['home'].includes(ui.view)) ui.view = 'count';
  // Nobody signed in on a device that has a business: sign in first. Nothing syncs until then.
  if (member && (!currentUser() || engine.status === STATUS.SIGNED_OUT) && !['signin', 'invite', 'join'].includes(ui.view)) {
    ui.auth.intro = ui.auth.intro || (engine.isLegacy
      ? 'BarBack Pro now asks everyone to sign in, so only your team can see your counts. Your counts on this device are kept.'
      : 'Your sign-in has ended. Sign in again to keep syncing. Your counts on this device are kept.');
    ui.view = 'signin';
  }
  if (member && currentUser() && engine.status === STATUS.NO_ACCESS && !['invite', 'join', 'signin'].includes(ui.view)) ui.view = 'needsinvite';
  if (member && !validArea()) ensureArea();

  const page = screens()[ui.view]();
  // Ease in only when the screen changes, not on every redraw while counting.
  const screenKey = ui.view;
  if (screenKey !== lastScreenKey) page.classList.add('enter');
  lastScreenKey = screenKey;
  const focused = ['setup', 'created', 'signin', 'invite', 'needsinvite', 'pick', 'join'].includes(ui.view); // Full screen, without the dashboard around it.
  $('#app').replaceChildren(isDesktop() && ctx.engine.isMember && !focused ? desktopShell(page) : page);

  if (member && currentUser() && ui.view === 'count' && !store.state.userName) openNameSheet();
  if (ui.focus) {
    const el = $('#app').querySelector(ui.focus) ?? document.querySelector(ui.focus);
    ui.focus = null;
    if (el) {
      el.focus();
      el.select?.();
    }
  }
}

function screens() {
  return {
    home: welcomeScreen,
    name: nameScreen,
    setup: setupScreen,
    created: createdScreen,
    join: joinScreen,
    invite: inviteScreen,
    signin: signinScreen,
    needsinvite: needsInviteScreen,
    pick: pickScreen,
    count: countScreen,
    beers: beersScreen,
    reports: reportsScreen,
    areas: areasScreen,
    business: businessScreen,
  };
}

// MARK: - Desktop dashboard shell

const isDesktop = () => window.matchMedia('(min-width: 900px)').matches;

// One image element, reused on every redraw. Making a new <img> each time flickers while it decodes.
let logoEl = null;
const shellLogo = () => {
  if (!logoEl) logoEl = h('img', { class: 'shell-logo', src: 'logo.svg', alt: '', width: 32, height: 32 });
  return logoEl;
};

/** Wide screens: a fixed sidebar and a header with the logo. The page sits to the right. */
function desktopShell(page) {
  const { store, engine } = ctx;
  const last7 = Array.from({ length: 7 }, (_, i) => addDays(localDay(), i - 6));
  const item = (label, active, onclick) => h('button', { class: `nav-item${active ? ' on' : ''}`, onclick }, label);
  const section = (label) => h('h4', { class: 'nav-h' }, label);
  const showArea = (id) => { ui.view = 'count'; setArea(id); };
  return h('div', { class: 'shell' },
    h('header', { class: 'shell-header' },
      h('div', { class: 'shell-brand' },
        shellLogo(),
        h('div', { class: 'brand' }, 'BarBack Pro')),
      h('div', { class: 'shell-biz' }, store.state.businessName || 'Business'),
      h('div', { class: 'shell-actions' },
        h('button', { class: 'btn', onclick: () => exportReport(last7) }, 'Export Excel'))),
    h('nav', { class: 'shell-side', 'aria-label': 'Main' },
      syncPill(),
      section('Overview'),
      item('Reports', ui.view === 'reports', () => go('reports')),
      section('Counts'),
      ...store.areaList.map((a) => item(a.name, ui.view === 'count' && ui.area === a.id, () => showArea(a.id))),
      item('Deliveries', ui.view === 'count' && ui.area === 'delivered', () => showArea('delivered')),
      item('Sales', ui.view === 'count' && ui.area === 'sales', () => showArea('sales')),
      section('Manage'),
      item('Products', ui.view === 'beers', () => go('beers')),
      item('Areas', ui.view === 'areas', () => go('areas')),
      item('Business & Team', ui.view === 'business', () => go('business')),
      trialNote()),
    h('div', { class: 'shell-main' }, page));
}

function screen(...children) {
  return h('main', { class: 'screen' }, ...children);
}

function countScreenEl(...children) {
  return h('main', { class: 'screen count-screen' }, ...children);
}

function navBar(title, left = null, right = null) {
  return h('header', { class: 'navbar' },
    h('div', { class: 'nav-side' }, left),
    h('h1', { class: 'nav-title' }, title),
    h('div', { class: 'nav-side end' }, right));
}

function backButton(label, onclick) {
  return h('button', { class: 'linkish nav-back', onclick }, icon('back', 18), label);
}

function errorLine() {
  return ui.error ? h('p', { class: 'error', role: 'alert' }, ui.error) : null;
}

function setError(message) {
  ui.error = message;
  render();
}

function busy(button, label) {
  button.disabled = true;
  button.dataset.label = button.textContent;
  button.textContent = label;
}

function unbusy(button) {
  button.disabled = false;
  if (button.dataset.label) button.textContent = button.dataset.label;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { value: text, readonly: true });
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function messageFor(err) {
  if (err instanceof MembershipError) return err.message;
  if (err instanceof SyncError) {
    if (err.kind === 'signedOut') return 'Your sign-in has ended. Sign in again.';
    if (err.kind === 'noAccess') return 'You\'re not on this team any more.';
    if (err.kind === 'offline') return 'No connection to the server. Connect to the internet and try again.';
    const known = {
      invite_expired: 'This invite link has expired or was turned off. Ask the owner for a new one.',
      owner_only: 'Only the owner can do that.',
      owner_cannot_leave: 'The owner can\'t leave. Delete the business instead.',
      too_many_businesses: 'This account already owns the most businesses allowed.',
      already_has_owner: 'This business already has an owner. Ask them for an invite link.',
    };
    for (const [k, v] of Object.entries(known)) if (err.message.includes(k)) return v;
    return `Server error: ${err.message}`;
  }
  return err?.message || 'Something went wrong.';
}

// MARK: - Welcome

function noticeLine() {
  return ui.notice ? h('p', { class: 'card pad notice', role: 'status' }, ui.notice) : null;
}

function welcomeScreen() {
  const step = (...parts) => h('li', {}, ...parts);
  return screen(
    h('section', { class: 'home' },
      h('img', { class: 'logo', src: 'logo.svg', alt: '', width: 120, height: 120 }),
      h('h1', { class: 'brand' }, 'BarBack Pro'),
      h('p', { class: 'tagline' }, 'Bar inventory counts, synced across your team')),
    noticeLine(),
    h('div', { class: 'stack home-actions' },
      h('button', { class: 'btn primary big', onclick: () => { ui.notice = ''; go('name'); } }, 'Start free trial'),
      h('button', { class: 'btn big', onclick: () => { ui.notice = ''; go('join'); } }, 'Join your team'),
      currentUser()
        ? h('p', { class: 'muted small center signed-in' }, `Signed in as ${currentUser().email} · `, signOutLink())
        : h('button', { class: 'linkish center', onclick: () => { ui.notice = ''; ui.auth.intro = ''; go('signin'); } }, 'Already on a team? Sign in')),
    h('section', { class: 'card how' },
      h('h2', {}, 'How it works'),
      h('ol', { class: 'steps-list' },
        step('Sign in with Google or your email and name your business. ', h('strong', {}, 'Free for 30 days, no card needed.')),
        step('Share your invite link. Your team signs in once and everyone sees the same counts.'),
        step('Tap ', icon('dots', 16), ' in the top left, choose ', h('strong', {}, 'Edit Products'), ', then tap ', icon('download', 16), ' to import your beer list.'),
        step('If someone leaves, remove them under ', h('strong', {}, 'Business & Team'), '. Everyone else carries on.'))),
  );
}

// MARK: - Sign in

/** Google, or a one-time code by email. Calls afterSignIn() once signed in. */
function signInPanel() {
  const a = ui.auth;
  const errorText = a.error ? h('p', { class: 'error', role: 'alert' }, a.error) : null;
  const google = h('button', { class: 'btn big', onclick: () => { location.href = googleSignInUrl(); } }, 'Continue with Google');

  if (!a.sent) {
    const emailInput = h('input', {
      type: 'email', placeholder: 'you@example.com', autocomplete: 'email', value: a.email,
      inputmode: 'email', enterkeyhint: 'send', 'aria-label': 'Email address',
    });
    const button = h('button', { class: 'btn primary big' }, 'Email me a sign-in code');
    const send = async () => {
      const email = emailInput.value.trim();
      if (!email) return;
      busy(button, 'Sending…');
      try {
        await sendSignInLink(email);
        Object.assign(a, { email, sent: true, error: '' });
      } catch (err) {
        unbusy(button);
        a.error = err.message;
      }
      render();
    };
    button.addEventListener('click', send);
    emailInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    return h('div', { class: 'stack signin' },
      google,
      h('p', { class: 'muted small center' }, 'or use your email, no password'),
      h('label', { class: 'card form-card field' }, h('span', {}, 'Email'), emailInput),
      errorText,
      button);
  }

  const codeInput = h('input', {
    type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 10,
    placeholder: '123456', enterkeyhint: 'go', 'aria-label': 'Sign-in code',
  });
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Sign in');
  codeInput.addEventListener('input', () => { button.disabled = codeInput.value.replace(/\D/g, '').length < 6; });
  const verify = async () => {
    busy(button, 'Signing in…');
    try {
      await verifyEmailCode(a.email, codeInput.value);
      Object.assign(a, { sent: false, error: '', intro: '' });
      await afterSignIn();
    } catch (err) {
      unbusy(button);
      a.error = err.message;
    }
    render();
  };
  button.addEventListener('click', verify);
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) verify(); });
  ui.focus = 'input[aria-label="Sign-in code"]';
  return h('div', { class: 'stack signin' },
    h('p', { class: 'card pad' }, `We emailed a sign-in code to ${a.email}. Enter it here.`),
    h('label', { class: 'card form-card field' }, h('span', {}, 'Sign-in code'), codeInput),
    errorText,
    button,
    h('button', { class: 'linkish center', onclick: () => { Object.assign(a, { sent: false, error: '' }); render(); } }, 'Use a different email'));
}

function signinScreen() {
  const member = ctx.engine.isMember;
  const back = () => {
    ui.auth.intro = '';
    if (readPending()) clearPending();
    go('home');
  };
  return screen(
    navBar('', member ? null : backButton('Back', back)),
    h('h2', { class: 'big-title' }, member && ctx.store.state.businessName ? `Sign in to ${ctx.store.state.businessName}` : 'Sign in'),
    h('p', { class: 'muted' }, ui.auth.intro || 'Sign in with the account your team invited.'),
    signInPanel(),
  );
}

function signOutLink() {
  return h('button', { class: 'linkish', onclick: confirmSignOut }, 'Sign out');
}

/** Signing out also removes this device's copy of the business, so a shared device keeps nothing. */
async function confirmSignOut() {
  const { store, engine } = ctx;
  if (engine.isMember) {
    const pending = store.pendingCount;
    const ok = await confirmDialog({
      title: 'Sign out?',
      body: `This device forgets ${store.state.businessName || 'the business'} until you sign in again.${pending ? ` ${pending} change${pending === 1 ? '' : 's'} haven't synced yet and will be lost.` : ''}`,
      action: 'Sign Out', danger: pending > 0,
    });
    if (!ok) return;
    await engine.forgetBusiness();
  }
  await signOut();
  ui.businesses = [];
  ui.team = null;
  ui.notice = '';
  go('home');
}

// MARK: - Set up

function nameScreen() {
  const input = h('input', {
    type: 'text', maxlength: MAX_BUSINESS_NAME, placeholder: 'e.g. The Corner Tap',
    autocomplete: 'organization', enterkeyhint: 'done', 'aria-label': 'Business name',
  });
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Start free trial');
  const update = () => { button.disabled = !cleanText(input.value, MAX_BUSINESS_NAME); };
  input.addEventListener('input', update);
  button.addEventListener('click', async () => {
    const name = cleanText(input.value, MAX_BUSINESS_NAME);
    if (!currentUser()) {
      writePending(name);
      ui.auth.intro = 'Sign in to start your 30-day free trial. No card needed. You\'ll own the business and can invite your team.';
      ui.auth.error = '';
      go('signin');
      return;
    }
    busy(button, 'Starting…');
    await runSetup(name);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !button.disabled) button.click();
  });
  ui.focus = 'input[aria-label="Business name"]';
  return screen(
    navBar('', backButton('Back', () => go(ctx.engine.isMember ? 'business' : 'home'))),
    h('h2', { class: 'big-title' }, 'Name your business'),
    h('p', { class: 'muted' }, 'It shows at the top of the screen for everyone on your team. You can change it later.'),
    h('label', { class: 'field' }, h('span', {}, 'Business name'), input),
    errorLine(),
    button,
  );
}

function copyButton(label, text, done) {
  return h('button', {
    class: 'btn', onclick: async (e) => {
      const btn = e.currentTarget;
      const ok = await copyText(text);
      btn.replaceChildren(icon(ok ? 'check' : 'x', 16), ok ? ` ${done}` : ' Copy failed');
      btn.classList.toggle('copied', ok);
    },
  }, icon('copy', 16), ` ${label}`);
}

function shareButton(link) {
  if (!navigator.share) return null;
  return h('button', {
    class: 'btn', onclick: () => navigator.share({
      title: `Join ${ctx.store.state.businessName || 'my team'} on BarBack Pro`,
      text: 'Open this link to join the team on BarBack Pro.',
      url: link,
    }).catch(() => { /* closed the share sheet */ }),
  }, 'Share');
}

const fmtDate = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function createdScreen() {
  const invite = ui.team?.invite;
  return screen(
    h('section', { class: 'setup' },
      h('p', { class: 'setup-kicker' }, 'Last step'),
      h('h2', { class: 'big-title' }, 'Invite your team'),
      h('p', { class: 'muted' }, 'Send this link to your team. They sign in once with Google or their email, and everyone sees the same counts.'),
      invite
        ? [
          h('div', { class: 'code-panel' },
            h('span', { class: 'code-label' }, `Invite link · works until ${fmtDate(invite.expires_at)}`),
            h('div', { class: 'invite-link' }, inviteLink(invite.token))),
          h('div', { class: 'copy-pair' },
            copyButton('Copy invite link', inviteLink(invite.token), 'Link copied'),
            shareButton(inviteLink(invite.token))),
        ]
        : h('p', { class: 'muted' }, 'You can create an invite link under Business & Team.'),
      h('p', { class: 'muted small' }, 'You can make a new link, turn it off, or remove people any time under Business & Team.'),
      h('button', { class: 'btn primary big', onclick: () => go(homeView()) }, 'Go to my dashboard')),
  );
}

// MARK: - Joining

function joinScreen() {
  const input = h('input', {
    type: 'url', placeholder: 'https://app.barbackpro.com/#invite=…', autocomplete: 'off',
    spellcheck: 'false', 'aria-label': 'Invite link', enterkeyhint: 'go',
  });
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Continue');
  input.addEventListener('input', () => { button.disabled = !tokenFromLink(input.value); });
  const paste = h('button', {
    class: 'btn', onclick: async () => {
      try {
        input.value = await navigator.clipboard.readText();
        input.dispatchEvent(new Event('input'));
      } catch {
        setError('Couldn\'t read the clipboard. Long-press the box and paste the link instead.');
      }
    },
  }, 'Paste');
  const open = () => {
    const token = tokenFromLink(input.value);
    if (!token) return;
    writeInviteToken(token);
    ui.inviteInfo = null;
    go('invite');
  };
  button.addEventListener('click', open);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) open(); });
  return screen(
    navBar('', backButton('Back', () => go(ctx.engine.isMember ? ui.view === 'join' && ctx.engine.status === STATUS.NO_ACCESS ? 'needsinvite' : 'business' : 'home'))),
    h('h2', { class: 'big-title' }, 'Join your team'),
    h('p', { class: 'muted' }, 'Ask the owner for the team\'s invite link. Opening it on this device is the easiest way in. Or paste it here.'),
    h('label', { class: 'field' }, h('span', {}, 'Invite link'), h('div', { class: 'row-inline' }, input, paste)),
    errorLine(),
    button,
    currentUser() ? null : h('button', { class: 'linkish center', onclick: () => { ui.auth.intro = ''; go('signin'); } }, 'Already on a team? Sign in'),
  );
}

function inviteScreen() {
  const { store, engine } = ctx;
  const token = readInviteToken();
  if (!token) {
    ui.view = engine.isMember ? homeView() : 'home';
    return screens()[ui.view]();
  }
  if (ui.inviteInfo === null && !ui.inviteLoading) {
    ui.inviteLoading = true;
    inviteInfo(token)
      .then((info) => { ui.inviteInfo = info ?? false; })
      .catch(() => { ui.inviteInfo = { name: null }; }) // Offline: still let them try.
      .finally(() => { ui.inviteLoading = false; refresh(); });
  }
  const info = ui.inviteInfo;
  const cancel = h('button', {
    class: 'linkish center', onclick: () => {
      clearInviteToken();
      ui.inviteInfo = null;
      ui.error = '';
      go(engine.isMember ? homeView() : 'home');
    },
  }, 'Cancel');

  if (info === false) {
    return screen(
      h('section', { class: 'home' },
        h('img', { class: 'logo', src: 'logo.svg', alt: '', width: 96, height: 96 }),
        h('h1', { class: 'brand' }, 'This link has expired')),
      h('p', { class: 'muted center' }, 'Invite links work for 7 days, and the owner can turn them off. Ask the owner for a new one.'),
      cancel);
  }

  const bizName = info?.name;
  const nameInput = h('input', {
    type: 'text', maxlength: MAX_PERSON_NAME, placeholder: 'e.g. Alex', value: store.state.userName ?? '',
    autocomplete: 'given-name', enterkeyhint: 'go', 'aria-label': 'Your name',
  });
  const user = currentUser();
  const otherBusiness = engine.isMember && store.state.businessName && store.state.businessName !== bizName;
  const nameOk = () => !!cleanText(nameInput.value, MAX_PERSON_NAME);
  const saveName = () => store.setUserName(nameInput.value);

  let action;
  if (user) {
    const button = h('button', { class: 'btn primary big', disabled: !nameOk() }, `Join${bizName ? ` ${bizName}` : ''}`);
    nameInput.addEventListener('input', () => { button.disabled = !nameOk(); });
    const submit = async () => {
      saveName();
      busy(button, 'Joining…');
      await joinWithInvite();
      render();
    };
    button.addEventListener('click', submit);
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) submit(); });
    action = [button, h('p', { class: 'muted small center signed-in' }, `Joining as ${user.email} · `, signOutLink())];
  } else {
    // Name first, then sign in. Signing in joins straight away (see afterSignIn).
    nameInput.addEventListener('change', saveName);
    nameInput.addEventListener('input', saveName);
    action = [h('p', { class: 'muted small' }, 'Then sign in, so only your team can see your counts:'), signInPanel()];
  }

  if (!user || !store.state.userName) ui.focus = ui.focus ?? 'input[aria-label="Your name"]';
  return screen(
    h('section', { class: 'home' },
      h('img', { class: 'logo', src: 'logo.svg', alt: '', width: 96, height: 96 }),
      h('h1', { class: 'brand' }, bizName ? `Join ${bizName}` : "You're invited"),
      h('p', { class: 'tagline' }, 'Enter your name. Your team sees it next to the counts you enter.')),
    h('div', { class: 'card form-card' }, h('label', { class: 'field' }, h('span', {}, 'Your name'), nameInput)),
    otherBusiness
      ? h('p', { class: 'warning' }, `This device is set up for ${store.state.businessName}. Joining switches it to ${bizName || 'the new team'}.`)
      : null,
    errorLine(),
    ...action,
    cancel,
  );
}

/** A device from before sign-in whose business already has an owner: it needs that owner's invite link. */
function needsInviteScreen() {
  const { store } = ctx;
  const pending = store.pendingCount;
  return screen(
    navBar('Invite needed'),
    h('h2', { class: 'big-title' }, `Ask for an invite to ${store.state.businessName || 'your team'}`),
    h('p', { class: 'muted' }, 'BarBack Pro now uses sign-in instead of a shared code. Ask the owner for the team\'s invite link and open it on this device.'),
    pending
      ? h('p', { class: 'card pad' }, `${pending} change${pending === 1 ? '' : 's'} on this device will be sent once you join.`)
      : null,
    h('button', { class: 'btn primary big', onclick: () => go('join') }, 'I have the link'),
    h('p', { class: 'muted small center signed-in' }, `Signed in as ${currentUser()?.email ?? ''} · `, signOutLink()),
  );
}

/** Signed in and on more than one team: choose which one this device shows. */
function pickScreen() {
  const { engine } = ctx;
  const roleLabel = { owner: 'Owner', staff: 'Team member' };
  const open = async (b, button) => {
    busy(button, 'Opening…');
    try {
      await engine.openBusiness(b);
      ui.team = null;
      go(homeView());
    } catch (err) {
      unbusy(button);
      setError(messageFor(err));
    }
  };
  return screen(
    navBar('', engine.isMember ? backButton('Back', () => go('business')) : null),
    h('h2', { class: 'big-title' }, 'Choose a business'),
    h('div', { class: 'stack' },
      ...ui.businesses.map((b) => {
        const current = b.id === ctx.store.state.businessId;
        const button = h('button', { class: `btn big pick-item${current ? ' on' : ''}`, onclick: (e) => open(b, e.currentTarget) },
          h('span', {}, b.name || 'Unnamed business'),
          h('small', {}, current ? 'On this device' : roleLabel[b.role] ?? ''));
        return button;
      })),
    errorLine(),
    h('button', { class: 'linkish center', onclick: () => go('name') }, 'Start a new business'),
    h('p', { class: 'muted small center signed-in' }, `Signed in as ${currentUser()?.email ?? ''} · `, signOutLink()),
  );
}

// MARK: - Count screen

function countScreen() {
  const { store, engine } = ctx;
  const brands = store.brandList;
  const daily = ui.area === 'delivered' || ui.area === 'sales';
  // Wide screens show AM and PM side by side. Deliveries and Sales have only one session.
  const wide = isDesktop() && !daily;

  // The sections for one session of the current day and area.
  const sectionsFor = (session) => {
    let total = 0;
    let entered = 0;
    const blocks = SECTION_ORDER.map((sec) => {
      const items = brands
        .filter((b) => (b.section ?? 'beer') === sec)
        .map((b) => ({ b, t: store.tally(ui.day, session, ui.area, b.id) }));
      if (!items.length) return null;
      const secTotal = roundQty(items.reduce((n, x) => n + tallyTotal(x.t, sec, x.b.bottleMl), 0));
      total = roundQty(total + secTotal);
      entered += items.filter((x) => !tallyIsEmpty(x.t)).length;
      const collapsed = ui.collapsed.has(sec);
      const units = rowUnits(sec);
      return h('section', { class: 'card count-card' },
        sectionHead(sec, secTotal, collapsed),
        collapsed ? null : h('div', {}, colHead(sec, units), ...items.map((x) => beerRow(x.b, x.t, session, units))));
    }).filter(Boolean);
    return { blocks, total, entered };
  };
  const footer = (r) => h('footer', { class: 'count-footer' },
    h('span', {}, `Entered ${r.entered}/${brands.length}`),
    h('span', { class: 'mono' }, `Total ${fmtQty(r.total)}`));
  const column = (session) => {
    const r = sectionsFor(session);
    return h('div', { class: 'session-col' },
      h('div', { class: 'session-head' },
        h('h3', { class: 'session-title' }, session.toUpperCase()),
        session === 'am' ? copyPmButton() : null),
      h('div', { class: 'sections' }, ...r.blocks),
      footer(r));
  };

  let body = null;
  if (brands.length) {
    if (wide) {
      body = h('div', { class: 'session-grid' }, column('am'), column('pm'));
    } else {
      const r = sectionsFor(ui.session);
      body = h('div', { class: 'sections' }, ...r.blocks);
    }
  } else {
    body = h('button', { class: 'linkish center add-products', onclick: () => go('beers') }, '+ Add Products');
  }

  return countScreenEl(
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', 'aria-label': 'Open sidebar', onclick: () => { ui.drawer = true; render(); } }, icon('menu', 22)),
      h('h1', { class: 'title' }, store.state.businessName || 'Beer Count'),
      h('span', { class: 'topbar-spacer', 'aria-hidden': 'true' })),
    engine.status === STATUS.LOCKED
      ? h('button', { class: 'banner danger', onclick: () => go('business') }, engine.isOwner
        ? 'Your trial has ended. Counts are saved on this device. Choose a plan to keep syncing.'
        : 'Your trial has ended. Counts are saved on this device. Ask the owner to choose a plan to keep syncing.')
      : null,
    ui.saveFailed
      ? h('p', { class: 'banner danger' }, 'Changes couldn\'t be saved on this phone. Free up some storage, then keep counting.')
      : null,
    areaSwitcher(),
    dayBar(),
    daily || wide ? null : segmented(['am', 'pm'].map((s) => ({ id: s, label: s.toUpperCase() })), ui.session, (id) => {
      ui.session = id;
      render();
    }),
    !daily && !wide && ui.session === 'am' ? copyPmButton() : null,
    body,
    brands.length && !wide ? footer(sectionsFor(ui.session)) : null,
    ui.drawer ? sidebar() : null,
  );
}

/** Areas, then Deliveries and Sales, then the other screens. */
function sidebar() {
  const { store } = ctx;
  const close = () => { ui.drawer = false; render(); };
  const item = (label, sub, active, onclick) => h('button', { class: `side-item${active ? ' on' : ''}`, onclick },
    h('span', {}, label), sub ? h('small', {}, sub) : null);
  const link = (label, onclick) => h('button', { class: 'side-link', onclick }, label);
  const goTo = (view) => () => { ui.drawer = false; go(view); };
  return h('div', { class: 'scrim', onclick: close },
    h('aside', { class: 'drawer', 'aria-label': 'Sidebar', onclick: (e) => e.stopPropagation() },
      syncPill(),
      h('h3', {}, 'Areas'),
      ...store.areaList.map((a) => item(a.name, null, ui.area === a.id, () => setArea(a.id))),
      item('Deliveries', null, ui.area === 'delivered', () => setArea('delivered')),
      item('Sales', null, ui.area === 'sales', () => setArea('sales')),
      h('button', { class: 'side-add', onclick: goTo('areas') }, 'Manage areas'),
      h('h3', {}, 'More'),
      link('Edit Products', goTo('beers')),
      link('Reports', goTo('reports')),
      link('Business & Team', goTo('business')),
      link('Export this day (Excel)', () => { ui.drawer = false; render(); exportReport([ui.day]); }),
      link('Export last 7 days (Excel)', () => {
        ui.drawer = false;
        render();
        exportReport(Array.from({ length: 7 }, (_, i) => addDays(localDay(), i - 6)));
      }),
      link(`Clear ${areaTitle(ui.area)} ${ui.session.toUpperCase()}`, async () => {
        ui.drawer = false;
        render();
        const ok = await confirmDialog({
          title: `Clear all ${ui.session.toUpperCase()} ${areaTitle(ui.area)} counts for ${dayFromString(ui.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}?`,
          action: 'Clear Counts', danger: true,
        });
        if (ok) store.clearArea(ui.day, ui.session, ui.area);
      }), trialNote()));
}

/** Selects an area or one of the two business-wide tabs. Deliveries are AM, Sales are PM. */
function setArea(id) {
  ui.area = id;
  if (id === 'delivered') ui.session = 'am';
  if (id === 'sales') ui.session = 'pm';
  ui.drawer = false;
  render();
}

/** Sync status as a pill: at the top of the side panel, out of the way of long business names. */
function syncPill() {
  const { engine } = ctx;
  return h('button', { class: `pill sync-pill ${engine.status}`, onclick: () => go('business') }, statusText());
}

/** Phone count screen: a row of every area (plus Deliveries and Sales) to switch between. */
function areaSwitcher() {
  const { store } = ctx;
  const tab = (id, label) => h('button', {
    class: `area-tab${ui.area === id ? ' on' : ''}`,
    'aria-current': ui.area === id ? 'true' : null,
    onclick: () => setArea(id),
  }, label);
  return h('nav', { class: 'area-switcher', 'aria-label': 'Areas' },
    ...store.areaList.map((a) => tab(a.id, a.name)),
    tab('delivered', 'Deliveries'),
    tab('sales', 'Sales'));
}

function areaTitle(id) {
  if (id === 'delivered') return 'Deliveries';
  if (id === 'sales') return 'Sales';
  return ctx.store.areaName(id);
}

function validArea() {
  return ctx.store.areaList.some((a) => a.id === ui.area) || ui.area === 'delivered' || ui.area === 'sales';
}

function ensureArea() {
  const first = ctx.store.areaList[0];
  ui.area = first ? first.id : 'delivered';
  if (ui.area === 'delivered') ui.session = 'am';
}

// MARK: - Areas

function areasScreen() {
  const { store } = ctx;
  const list = store.areaList;
  const nameInput = h('input', { type: 'text', placeholder: 'Add an area, e.g. Bar 2 or Storage', maxlength: 40, 'aria-label': 'New area name', autocapitalize: 'words' });
  const add = () => {
    if (!cleanText(nameInput.value, 40)) return;
    if (ctx.engine.subscription?.plan === 'starter' && list.length >= 2) {
      ui.error = 'Your Starter plan covers two areas. Email support@barbackpro.com to move to the full plan.';
      render();
      return;
    }
    store.addArea(nameInput.value);
    ui.focus = 'input[aria-label="New area name"]';
    render();
  };
  return h('main', { class: 'screen count-screen' },
    navBar('Areas', null, h('button', { class: 'linkish', onclick: () => go('count') }, 'Done')),
    h('p', { class: 'muted' }, 'Each area has its own counts. Rename, reorder or remove them here. Deliveries and Sales are always there.'),
    h('section', { class: 'card list-card' },
      list.length ? null : h('p', { class: 'muted pad' }, 'No areas yet.'),
      ...list.map((a, i) => areaRow(a, i, list.length))),
    errorLine(),
    h('form', { class: 'addrow', onsubmit: (e) => { e.preventDefault(); add(); } },
      h('div', { class: 'row-inline' }, nameInput, h('button', { class: 'btn', type: 'submit' }, 'Add'))),
    h('p', { class: 'muted small' }, 'Removing an area hides it. Its past counts stay in old reports.'),
  );
}

function areaRow(area, index, count) {
  const { store } = ctx;
  const input = h('input', {
    type: 'text', class: 'inline', value: area.name, maxlength: 40, 'aria-label': `Area name, ${area.name}`,
    onchange: (e) => {
      if (cleanText(e.target.value, 40)) store.renameArea(area.id, e.target.value);
      else e.target.value = area.name;
    },
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
  });
  return h('div', { class: 'edit-row' },
    input,
    h('div', { class: 'edit-tools' },
      h('button', { class: 'sq', 'aria-label': 'Move up', disabled: index === 0, onclick: () => store.moveArea(area.id, -1) }, icon('up', 16)),
      h('button', { class: 'sq', 'aria-label': 'Move down', disabled: index === count - 1, onclick: () => store.moveArea(area.id, 1) }, icon('down', 16)),
      h('button', {
        class: 'sq danger', 'aria-label': `Remove ${area.name}`,
        onclick: async () => {
          const ok = await confirmDialog({
            title: `Remove ${area.name}?`,
            body: 'It disappears from the sidebar. Its past counts stay in old reports.',
            action: 'Remove', danger: true,
          });
          if (!ok) return;
          store.deleteArea(area.id);
          if (ui.area === area.id) ensureArea();
          render();
        },
      }, icon('x', 16))));
}

/** Copies yesterday's PM counts for this area into this day's AM counts. */
function copyPmButton() {
  const { store } = ctx;
  const prev = addDays(ui.day, -1);
  const brands = store.brandList;
  const area = areaTitle(ui.area);
  const hasPm = brands.some((b) => !tallyIsEmpty(store.tally(prev, 'pm', ui.area, b.id)));
  const amCount = brands.filter((b) => !tallyIsEmpty(store.tally(ui.day, 'am', ui.area, b.id))).length;
  const copy = async () => {
    if (amCount) {
      const ok = await confirmDialog({
        title: `Replace today's AM ${area} counts?`,
        body: `This copies yesterday's PM ${area} counts over the ${amCount} AM count${amCount === 1 ? '' : 's'} already entered here.`,
        action: 'Copy', danger: true,
      });
      if (!ok) return;
    }
    store.copyCounts(prev, 'pm', ui.day, 'am', ui.area);
    render();
  };
  if (!hasPm) return null;
  return h('div', { class: 'copy-row' },
    h('button', { class: 'chip', onclick: copy }, "Copy yesterday's PM counts"));
}

function dayBar() {
  const today = localDay();
  const label = dayFromString(ui.day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  return h('div', { class: 'daybar' },
    h('button', { class: 'icon-btn', 'aria-label': 'Previous day', onclick: () => setDay(addDays(ui.day, -1)) }, icon('prev', 20)),
    h('label', { class: 'datepick' },
      h('span', { class: 'mono' }, label),
      h('input', {
        type: 'date', value: ui.day, max: today, 'aria-label': 'Choose a day',
        onchange: (e) => e.target.value && setDay(e.target.value),
      })),
    h('button', { class: 'icon-btn', 'aria-label': 'Next day', disabled: ui.day >= today, onclick: () => setDay(addDays(ui.day, 1)) }, icon('next', 20)),
    ui.day !== today ? h('button', { class: 'chip', onclick: () => setDay(today) }, 'Today') : null,
  );
}

function setDay(day) {
  ui.day = day;
  render();
}

function segmented(options, selected, onPick) {
  return h('div', { class: 'segmented', role: 'group' },
    options.map((o) => h('button', {
      class: o.id === selected ? 'on' : '',
      'aria-pressed': o.id === selected ? 'true' : 'false',
      onclick: () => onPick(o.id),
    }, o.label)));
}

/**
 * The counters a section shows. Wine and liquor Sales are entered in sales units (glasses, shots);
 * everything else in the section's packs (cases, bottles, open bottles).
 */
function rowUnits(section) {
  if (ui.area === 'sales' && isPourSection(section)) {
    const units = ctx.store.salesUnits(section);
    if (units.length) return units.map((u) => ({ ...u, pour: true, label: u.name, short: u.name }));
  }
  return unitsForArea(section, ui.area);
}

function beerRow(beer, t, session = ui.session, units = sectionUnits(beer.section)) {
  const total = tallyTotal(t, beer.section, beer.bottleMl);
  // Sales entered in bottles before sales units existed still count; show them so the total adds up.
  const earlier = units[0]?.pour ? tallyTotal({ ...t, pours: {} }, beer.section) : 0;
  const clearEarlier = () => {
    const cur = ctx.store.tally(ui.day, session, ui.area, beer.id);
    ctx.store.setTally(ui.day, session, ui.area, beer.id, { ...cur, cases: 0, sixPacks: 0, singles: 0, tenths: 0 });
  };
  return h('div', { class: 'row' },
    earlier
      ? h('span', { class: 'beer' }, beer.name,
        h('small', { class: 'earlier muted' }, `+ ${fmtQty(earlier)} btl entered earlier · `,
          h('button', { class: 'linkish', onclick: clearEarlier, 'aria-label': `Clear bottles entered earlier for ${beer.name}` }, 'Clear')))
      : h('span', { class: 'beer' }, beer.name),
    ...units.map((u) => counter(beer, u, u.pour ? (t.pours?.[u.id]?.n ?? 0) : t[u.id], session)),
    h('span', { class: `tot mono${total ? '' : ' zero'}` }, fmtQty(total)));
}

/** Header of a section on the count screen. Tap to fold it up or open it. */
function sectionHead(section, total, collapsed) {
  return h('button', {
    class: 'section-head', 'aria-expanded': String(!collapsed),
    onclick: () => toggleSection(section),
  },
    h('span', { class: 'chev' }, collapsed ? '▸' : '▾'),
    h('span', { class: 'section-title' }, SECTIONS[section].title),
    h('span', { class: 'mono muted' }, fmtQty(total)));
}

function colHead(section, units = sectionUnits(section)) {
  return h('div', { class: 'col-head' },
    h('span', { class: 'col-beer' }, SECTIONS[section].title.toUpperCase()),
    ...units.map((u) => h('span', { class: `col-unit${u.pour ? ' pour' : ''}`, title: u.label }, u.short)),
    h('span', { class: 'col-total' }, 'TOTAL'));
}

const COLLAPSED_KEY = 'bbp-collapsed-sections';

function loadCollapsed() {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) || '[]'));
  } catch {
    return new Set();
  }
}

function toggleSection(section) {
  if (ui.collapsed.has(section)) ui.collapsed.delete(section);
  else ui.collapsed.add(section);
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ui.collapsed]));
  } catch {
    // Storage blocked: the fold state just won't be remembered.
  }
  render();
}

/** The iPhone's vertical + / count / − control. Open bottles step by a tenth and show 0.6. */
function counter(beer, unit, value = 0, session = ui.session) {
  const { store } = ctx;
  const adjust = (delta) => (unit.pour
    ? store.adjustPour(ui.day, session, ui.area, beer.id, unit, delta)
    : store.adjust(ui.day, session, ui.area, beer.id, unit.id, delta));
  const step = unit.tenths ? 'a tenth of a bottle' : `one ${unit.label}`;
  const shown = unit.tenths ? (value / 10).toFixed(1) : String(value);
  return h('div', { class: `counter${unit.tenths ? ' tenths' : ''}` },
    h('button', { class: 'plus', 'aria-label': `Add ${step}, ${beer.name}`, onclick: () => adjust(1) }, '+'),
    h('input', {
      type: 'number', inputmode: unit.tenths ? 'decimal' : 'numeric', min: '0', step: unit.tenths ? '0.1' : '1', value: shown,
      class: value ? '' : 'zero', 'aria-label': `${beer.name}, ${unit.label}`,
      // Select the whole number on tap, and keep the browser from placing the cursor after it.
      onfocus: (e) => setTimeout(() => e.target.select(), 0),
      onmouseup: (e) => e.preventDefault(),
      onclick: (e) => e.target.select(),
      onchange: (e) => {
        const raw = Math.max(0, Number(String(e.target.value).replace(',', '.')) || 0);
        // Open bottles are typed as 0.6 and stored as 6 tenths.
        const n = unit.tenths ? Math.round(raw * 10) : Math.floor(raw);
        e.target.value = unit.tenths ? (n / 10).toFixed(1) : String(n);
        if (unit.pour) store.setPour(ui.day, session, ui.area, beer.id, unit, n);
        else store.setTally(ui.day, session, ui.area, beer.id, { ...store.tally(ui.day, session, ui.area, beer.id), [unit.id]: n });
      },
    }),
    h('button', { class: 'minus', disabled: value === 0, 'aria-label': `Remove ${step}, ${beer.name}`, onclick: () => adjust(-1) }, '−'));
}

function statusText() {
  const { store, engine } = ctx;
  const pending = store.pendingCount;
  switch (engine.status) {
    case STATUS.SYNCING: return 'Syncing…';
    case STATUS.OFFLINE: return pending ? `Offline · ${pending} saved` : 'Offline';
    case STATUS.SIGNED_OUT: return 'Signed out';
    case STATUS.NO_ACCESS: return 'No access';
    case STATUS.ERROR: return 'Sync problem';
    case STATUS.LOCKED: return 'Paused';
    default:
      if (pending) return `${pending} to upload`;
      return store.state.lastSynced
        ? `Synced ${new Date(store.state.lastSynced).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
        : 'Synced';
  }
}

// MARK: - Menu and sheets

function menuItem(label, onclick, danger = false) {
  return h('button', { class: `menu-item${danger ? ' danger' : ''}`, onclick }, label);
}

function saveFile(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * Owner: gathers everything the business has into one zip file. Preparing a year can take a while,
 * so the file is saved from its own button once it's ready (phones block downloads that start by themselves).
 */
async function exportEverything() {
  const { store, engine } = ctx;
  const progress = h('p', { class: 'muted', role: 'status' }, 'Getting your data…');
  openSheet(h('div', { class: 'menu' }, h('h2', {}, 'Preparing your export'), progress), { dismissable: false });
  try {
    await engine.pullEverything();
    const members = await api.members(store.state.businessId);
    const file = await buildFullExport(store, members, (text) => { progress.textContent = text; });
    const mb = file.blob.size / 1048576;
    openSheet(h('div', { class: 'menu' },
      h('h2', {}, 'Your export is ready'),
      h('p', { class: 'muted' }, file.days
        ? `${file.days} day${file.days === 1 ? '' : 's'} of counts, ${shortDate(file.from)} to ${shortDate(file.to)}. ${mb < 0.1 ? 'Under 0.1' : mb.toFixed(1)} MB.`
        : 'There are no counts yet, so this has your products, areas and team only.'),
      h('button', { class: 'btn primary big', onclick: () => { saveFile(file.blob, file.name); closeSheet(); } }, 'Save File'),
      h('button', { class: 'btn big', onclick: () => closeSheet() }, 'Cancel')), { dismissable: false });
  } catch (err) {
    if (!(err instanceof SyncError) || err.kind === 'server') engine.reportError('full_export', err);
    openSheet(h('div', { class: 'menu' },
      h('h2', {}, 'Couldn\'t create the export'),
      h('p', { class: 'muted' }, messageFor(err)),
      h('button', { class: 'btn primary big', onclick: () => closeSheet() }, 'OK')));
  }
}

const shortDate = (day) => dayFromString(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** The owner's "Your data" card. */
function dataSection() {
  return h('section', { class: 'card form-card' },
    h('h2', {}, 'Your data'),
    h('p', { class: 'muted small' }, 'Every daily report and count since you started, plus your products, areas and team, as Excel files in one zip. It works even if your trial or plan has ended.'),
    h('button', { class: 'btn', onclick: exportEverything }, icon('download', 18), ' Export everything'));
}

async function exportReport(days) {
  try {
    const reports = days.map((d) => dayReport(ctx.store, d));
    const bytes = buildWorkbook(reports);
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    saveFile(blob, days.length > 1
      ? `Beer Counts ${days[0]} to ${days[days.length - 1]}.xlsx`
      : `Beer Counts ${days[0]}.xlsx`);
  } catch (err) {
    openSheet(h('div', { class: 'menu' },
      h('h2', {}, 'Couldn\'t create the report'),
      h('p', { class: 'muted' }, err.message),
      h('button', { class: 'btn primary big', onclick: closeSheet }, 'OK')));
  }
}

function openSheet(content, { dismissable = true } = {}) {
  const sheet = $('#sheet');
  sheet.dataset.dismissable = dismissable ? 'yes' : 'no';
  sheet.replaceChildren(h('div', { class: 'sheet-card', role: 'dialog', 'aria-modal': 'true' }, content));
  sheet.hidden = false;
  const first = sheet.querySelector('input, button');
  first?.focus();
}

function closeSheet(fromKey = false) {
  const sheet = $('#sheet');
  if (sheet.hidden) return;
  if (fromKey && sheet.dataset.dismissable !== 'yes') return;
  sheet.hidden = true;
  sheet.replaceChildren();
}

function confirmDialog({ title, body = null, action, danger = false, typeToConfirm = null }) {
  return new Promise((resolve) => {
    const input = typeToConfirm
      ? h('input', { type: 'text', placeholder: typeToConfirm, autocapitalize: 'characters', 'aria-label': `Type ${typeToConfirm} to confirm` })
      : null;
    const confirm = h('button', {
      class: `btn big${danger ? ' danger-fill' : ' primary'}`,
      disabled: !!typeToConfirm,
      onclick: () => { closeSheet(); resolve(true); },
    }, action);
    if (input) input.addEventListener('input', () => { confirm.disabled = input.value.trim() !== typeToConfirm; });
    const cancel = h('button', { class: 'btn big', onclick: () => { closeSheet(); resolve(false); } }, 'Cancel');
    openSheet(h('div', { class: 'menu' },
      h('h2', {}, title),
      body ? h('p', { class: 'muted' }, body) : null,
      input,
      confirm,
      cancel));
  });
}

function openNameSheet() {
  if (ui.nameSheetOpen) return;
  ui.nameSheetOpen = true;
  const input = h('input', { type: 'text', maxlength: MAX_PERSON_NAME, autocomplete: 'given-name', 'aria-label': 'Your name', enterkeyhint: 'done' });
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Continue');
  input.addEventListener('input', () => { button.disabled = !cleanText(input.value, MAX_PERSON_NAME); });
  const save = () => {
    ctx.engine.setMyName(cleanText(input.value, MAX_PERSON_NAME));
    ui.nameSheetOpen = false;
    closeSheet();
    render();
  };
  button.addEventListener('click', save);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) save(); });
  openSheet(h('div', { class: 'menu' },
    h('h2', {}, 'What\'s your name?'),
    h('p', { class: 'muted' }, 'It\'s shown next to the counts you enter, so your team can see who counted what. You can change it later under Business & Team.'),
    input,
    button), { dismissable: false });
  setTimeout(() => input.focus(), 50);
}

// MARK: - Edit beers

function beersScreen() {
  const { store } = ctx;
  const list = store.brandList;
  const fileInput = h('input', { type: 'file', accept: '.xlsx,.csv,.txt', hidden: true });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const names = await readBeerNames(file);
      const plan = planImport(names, store.brandList.map((b) => b.name));
      showImportPlan(plan, ui.addSection);
    } catch (err) {
      openSheet(h('div', { class: 'menu' },
        h('h2', {}, 'Couldn\'t import'),
        h('p', { class: 'muted' }, err.message),
        h('button', { class: 'btn primary big', onclick: closeSheet }, 'OK')));
    }
  });

  const addInput = h('input', { type: 'text', placeholder: 'Add a beer, wine or liquor', maxlength: 200, autocapitalize: 'words', 'aria-label': 'New beer name' });
  const addBeer = () => {
    const name = cleanText(addInput.value, 200);
    if (!name) return;
    store.addBeers([name], ui.addSection);
    ui.focus = 'input[aria-label="New beer name"]';
    render();
  };

  const sort = ui.productSort ?? 'manual';
  const groups = SECTION_ORDER.map((sec) => {
    const items = list.filter((b) => (b.section ?? 'beer') === sec);
    if (!items.length) return null;
    const def = store.parDefault(sec);
    // One default par per section, shared with the team. Products at that par are highlighted.
    const defInput = h('input', {
      type: 'number', min: '0', inputmode: 'numeric', class: 'par-input', placeholder: '–',
      value: def ?? '', 'aria-label': `Default par for ${SECTIONS[sec].title}`,
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      onchange: (e) => ctx.engine.setParDefault(sec, String(e.target.value).trim()),
    });
    return h('section', { class: 'card list-card' },
      h('div', { class: 'list-head' }, SECTIONS[sec].title, h('span', { class: 'muted' }, ` · ${items.length}`)),
      h('label', { class: `par-default${def != null ? ' set' : ''}` }, defInput, h('span', {}, 'Default par')),
      isPourSection(sec) ? salesUnitsLine(sec) : null,
      columnHead(sec, sort),
      ...sortedProducts(items, sort, sec).map((b) => beerEditRow(b, sec, sort === 'manual')));
  }).filter(Boolean);

  return screen(
    navBar('Edit Products', null, h('button', { class: 'linkish', onclick: () => go('count') }, 'Done')),
    h('p', { class: 'muted' }, 'Beer, wine and liquor each have their own list. Drag the :: handle to set the order within a list. Deleting an item removes it from future reports.'),
    list.length
      ? h('div', { class: 'sections' }, ...groups)
      : h('div', { class: 'card pad' }, h('p', { class: 'muted' }, 'No beers, wine or liquor yet.')),
    h('div', { class: 'field' },
      h('span', {}, 'Add to'),
      segmented(SECTION_ORDER.map((s) => ({ id: s, label: SECTIONS[s].title })), ui.addSection, (id) => {
        ui.addSection = id;
        render();
      })),
    h('form', {
      class: 'addrow',
      onsubmit: (e) => { e.preventDefault(); addBeer(); },
    }, h('div', { class: 'row-inline' }, addInput, h('button', { class: 'btn', type: 'submit' }, 'Add'))),
    h('button', { class: 'btn big', onclick: () => fileInput.click() }, icon('download', 18), ` Import into ${SECTIONS[ui.addSection].title}`),
    h('p', { class: 'muted small' }, 'Import an Excel (.xlsx) or CSV file that has only names: one column, one name per row, no header row. Names already in the list are skipped.'),
    fileInput,
  );
}

/** "Sales units: Bottle · 5 oz glass · 9 oz glass" under a wine or liquor list. The owner can edit them. */
function salesUnitsLine(sec) {
  const { store, engine } = ctx;
  const units = store.salesUnits(sec);
  const summary = units.length ? units.map((u) => u.name).join(' · ') : 'Bottles only';
  return h('div', { class: 'sales-units-line' },
    h('span', { class: 'muted' }, 'Sales units'),
    h('span', { class: 'sales-units-list' }, summary),
    engine.isOwner ? h('button', { class: 'linkish', onclick: () => editSalesUnits(sec) }, 'Edit') : null);
}

/** Sheet for editing one section's sales units: name and size in oz (blank size = a full bottle). */
function editSalesUnits(sec) {
  const { store, engine } = ctx;
  const title = SECTIONS[sec].title;
  let units = store.salesUnits(sec).map((u) => ({ ...u }));
  const newId = () => `u${Math.random().toString(36).slice(2, 10)}`;
  const list = h('div', { class: 'unit-list' });
  const error = h('p', { class: 'muted small unit-error' });
  const addBtn = h('button', { class: 'btn', type: 'button' }, '+ Add unit');

  const draw = () => {
    list.replaceChildren(...units.map((u, i) => h('div', { class: 'unit-row' },
      h('input', {
        type: 'text', value: u.name, maxlength: 30, placeholder: 'Name', 'aria-label': `Unit ${i + 1} name`,
        oninput: (e) => { u.name = e.target.value; },
      }),
      h('label', { class: 'unit-oz' },
        h('input', {
          type: 'number', inputmode: 'decimal', min: '0', step: '0.25', value: u.oz ?? '', placeholder: 'bottle',
          'aria-label': `Unit ${i + 1} size in ounces, blank for a full bottle`,
          oninput: (e) => { const v = String(e.target.value).trim(); u.oz = v === '' ? null : Number(v); },
        }),
        h('span', {}, 'oz')),
      h('button', {
        class: 'sq danger', type: 'button', 'aria-label': `Remove ${u.name || 'unit'}`,
        onclick: () => { units.splice(i, 1); draw(); },
      }, icon('x', 16)))));
    addBtn.disabled = units.length >= MAX_SALES_UNITS;
  };
  addBtn.onclick = () => {
    units.push({ id: newId(), name: '', oz: null });
    draw();
    list.querySelector('.unit-row:last-child input')?.focus();
  };

  const save = () => {
    const clean = units.map((u) => ({ ...u, name: cleanText(u.name, 30) })).filter((u) => u.name);
    const bad = clean.find((u) => u.oz != null && !(u.oz > 0 && u.oz <= 200));
    if (bad) { error.textContent = `Check the size of ${bad.name}: use ounces, like 5 or 1.5.`; return; }
    const all = POUR_SECTIONS.reduce((o, s) => ({ ...o, [s]: s === sec ? clean : store.salesUnits(s) }), {});
    engine.setSalesUnits(all);
    closeSheet();
    render();
  };

  draw();
  openSheet(h('div', { class: 'menu unit-editor' },
    h('h2', {}, `${title} sales units`),
    h('p', { class: 'muted small' }, `What you sell ${title.toLowerCase()} by. Leave the size blank for a full bottle. Sales entered before a change keep the size they were entered with.`),
    list,
    addBtn,
    error,
    h('button', {
      class: 'linkish small', type: 'button',
      onclick: () => { units = DEFAULT_SALES_UNITS[sec].map((u) => ({ ...u })); draw(); },
    }, 'Reset to defaults'),
    h('div', { class: 'row-inline' },
      h('button', { class: 'btn big', type: 'button', onclick: closeSheet }, 'Cancel'),
      h('button', { class: 'btn primary big', type: 'button', onclick: save }, 'Save'))));
}

/** Column titles above each product list. Tap one to sort by it; tap it again to go back to manual order. */
function columnHead(sec, sort) {
  const pick = (id) => () => { ui.productSort = ui.productSort === id ? 'manual' : id; render(); };
  return h('div', { class: 'col-head', 'data-sec': sec },
    h('span', { class: 'col-handle' }),
    h('button', { class: `col-sort${sort === 'az' ? ' on' : ''}`, onclick: pick('az'), 'aria-label': 'Sort by product name' },
      `Product ${sort === 'az' ? '↑' : '⇅'}`),
    h('button', { class: `col-sort col-par${sort === 'par' ? ' on' : ''}`, onclick: pick('par'), 'aria-label': 'Sort by par' },
      `Par ${sort === 'par' ? '↓' : '⇅'}`),
    h('span', { class: 'col-tools' }));
}

/** Products in the order the list shows them: manual order, A–Z, or by par (highest first). */
function sortedProducts(items, sort, sec) {
  const { store } = ctx;
  if (sort === 'az') return [...items].sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'par') {
    const eff = (b) => b.par ?? store.parDefault(sec);
    return [...items].sort((a, b) => {
      const x = eff(a);
      const y = eff(b);
      if (x == null && y == null) return a.name.localeCompare(b.name);
      if (x == null) return 1;
      if (y == null) return -1;
      return y - x || a.name.localeCompare(b.name);
    });
  }
  return items;
}

// Drag to reorder (pointer based, so it works with a finger too). Only in manual order.
let drag = null;

function startDrag(e, beer, sec) {
  e.preventDefault();
  const row = e.currentTarget.closest('.edit-row');
  drag = { id: beer.id, sec, row, over: null, after: false };
  row.classList.add('dragging');
  window.addEventListener('pointermove', moveDrag);
  window.addEventListener('pointerup', endDrag, { once: true });
  window.addEventListener('pointercancel', cancelDrag, { once: true });
}

function moveDrag(e) {
  if (!drag) return;
  document.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('.edit-row[data-beer]');
  if (!el || el.dataset.sec !== drag.sec || el.dataset.beer === drag.id) { drag.over = null; return; }
  const r = el.getBoundingClientRect();
  drag.after = e.clientY > r.top + r.height / 2;
  drag.over = el.dataset.beer;
  el.classList.add(drag.after ? 'drop-after' : 'drop-before');
}

function endDrag() {
  window.removeEventListener('pointermove', moveDrag);
  window.removeEventListener('pointercancel', cancelDrag);
  const d = drag;
  drag = null;
  if (!d) return;
  d.row.classList.remove('dragging');
  if (d.over) {
    const ids = ctx.store.brandList.filter((b) => (b.section ?? 'beer') === d.sec).map((b) => b.id);
    ids.splice(ids.indexOf(d.id), 1);
    ids.splice(ids.indexOf(d.over) + (d.after ? 1 : 0), 0, d.id);
    ctx.store.reorderBeers(d.sec, ids);
  }
  render();
}

function cancelDrag() {
  window.removeEventListener('pointermove', moveDrag);
  drag = null;
  render();
}

function beerEditRow(beer, sec, manual) {
  const { store } = ctx;
  const editing = ui.editingBeer === beer.id;
  const commit = (value) => {
    ui.editingBeer = null;
    const name = cleanText(value, 200);
    if (name && name !== beer.name) store.renameBeer(beer.id, name);
    else render();
  };
  const nameEl = editing
    ? h('input', {
      type: 'text', class: 'inline', value: beer.name, maxlength: 200, 'aria-label': 'Beer name',
      onblur: (e) => commit(e.target.value),
      onkeydown: (e) => {
        if (e.key === 'Enter') e.target.blur();
        if (e.key === 'Escape') { ui.editingBeer = null; e.target.value = beer.name; render(); }
      },
    })
    : h('button', {
      class: 'linkish beer-name',
      onclick: () => { ui.editingBeer = beer.id; ui.focus = 'input[aria-label="Beer name"]'; render(); },
    }, beer.name);
  if (editing) ui.focus = 'input[aria-label="Beer name"]';

  // A product with no par of its own uses the section default. Matching the default is highlighted;
  // typing the default back in clears the product's own par, so it keeps following the default.
  const def = store.parDefault(sec);
  const eff = beer.par ?? def;
  const adheres = def != null && eff === def;
  const parInput = h('input', {
    type: 'number', min: '0', inputmode: 'numeric', class: 'par-input', placeholder: '–',
    value: eff ?? '', 'aria-label': `Par for ${beer.name}`,
    onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
    onchange: (e) => {
      const v = String(e.target.value).trim();
      const n = v === '' ? null : Math.max(0, Math.round(Number(v)));
      store.updateBeer(beer.id, { par: n === null || (def != null && n === def) ? null : n });
    },
  });

  return h('div', { class: 'edit-row', 'data-beer': beer.id, 'data-sec': sec },
    manual
      ? h('button', { class: 'drag-handle', 'aria-label': `Drag ${beer.name}`, onpointerdown: (e) => startDrag(e, beer, sec) }, '::')
      : null,
    nameEl,
    isPourSection(sec) ? bottleSizeSelect(beer) : null,
    h('label', { class: `par-field${adheres ? ' at-default' : ''}` }, h('span', {}, 'Par'), parInput),
    h('div', { class: 'edit-tools' },
      h('button', {
        class: 'sq danger', 'aria-label': `Delete ${beer.name}`,
        onclick: async () => {
          const ok = await confirmDialog({
            title: `Delete ${beer.name}?`,
            body: 'It\'s removed from the count screen and future reports. Past counts stay in old reports.',
            action: 'Delete', danger: true,
          });
          if (ok) store.deleteBeer(beer.id);
        },
      }, icon('x', 16))));
}

/** Bottle size for a wine or liquor product, so a 5 oz glass knows how much of a bottle it is. */
function bottleSizeSelect(beer) {
  const cur = beer.bottleMl ?? DEFAULT_BOTTLE_ML;
  const label = (ml) => (ml >= 1000 ? `${ml / 1000} L` : `${ml} ml`);
  return h('select', {
    class: 'size-select', 'aria-label': `Bottle size for ${beer.name}`,
    onchange: (e) => {
      const ml = Number(e.target.value);
      ctx.store.updateBeer(beer.id, { bottleMl: ml === DEFAULT_BOTTLE_ML ? null : ml });
    },
  }, ...BOTTLE_SIZES.map((ml) => h('option', { value: String(ml), selected: ml === cur }, label(ml))));
}

function showImportPlan(plan, section = 'beer') {
  const { store } = ctx;
  openSheet(h('div', { class: 'menu import-plan' },
    h('h2', {}, 'Import beers'),
    plan.toAdd.length === 0
      ? h('p', { class: 'muted' }, 'Every beer in this file is already in your list. Nothing to add.')
      : h('p', { class: 'muted' }, 'Added to the end of your list, in this order. They\'ll sync to the other phones.'),
    plan.toAdd.length
      ? h('div', { class: 'import-list' },
        h('h3', {}, `Will be added (${plan.toAdd.length})`),
        h('ol', {}, plan.toAdd.map((n) => h('li', {}, n))))
      : null,
    plan.duplicates.length
      ? h('div', { class: 'import-list muted' },
        h('h3', {}, `Skipped: already in your list (${plan.duplicates.length})`),
        h('ul', {}, plan.duplicates.map((n) => h('li', {}, n))))
      : null,
    h('div', { class: 'row-inline' },
      h('button', { class: 'btn big', onclick: closeSheet }, 'Cancel'),
      h('button', {
        class: 'btn primary big', disabled: plan.toAdd.length === 0,
        onclick: () => { store.addBeers(plan.toAdd, section); closeSheet(); render(); },
      }, `Add ${plan.toAdd.length}`))));
}

// MARK: - Reports

const REPORT_PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'last7', label: 'Last 7 days' },
  { key: 'last30', label: 'Last 30 days' },
  { key: 'all', label: 'All time' },
];

const shortDay = (day) => dayFromString(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** The window the reports show: { from, to, label }. Presets are relative to today. */
function reportWindow(store) {
  const r = ui.report;
  const today = localDay();
  if (r.preset === 'custom') {
    const from = r.from ?? addDays(today, -6);
    const to = r.to ?? from;
    return { from, to, label: from === to ? shortDay(from) : `${shortDay(from)} to ${shortDay(to)}` };
  }
  const preset = REPORT_PRESETS.find((p) => p.key === r.preset) ?? REPORT_PRESETS[2];
  const from = {
    today, yesterday: addDays(today, -1), last7: addDays(today, -6), last30: addDays(today, -29),
    all: firstCountDay(store) ?? today,
  }[preset.key];
  return { from, to: preset.key === 'yesterday' ? from : today, label: preset.label };
}

function choosePreset(key) {
  Object.assign(ui.report, { preset: key, open: false, pending: null, month: null });
  render();
}

/** Click one day to start a window, click another to finish it. Clicking the same day twice quickly shows just that day. */
function pickReportDay(day) {
  const r = ui.report;
  const now = Date.now();
  const double = r.lastClick && r.lastClick.day === day && now - r.lastClick.at < 450;
  r.lastClick = { day, at: now };
  r.preset = 'custom';
  if (double) {
    Object.assign(r, { from: day, to: day, pending: null });
  } else if (r.pending) {
    const [a, b] = [r.pending, day].sort();
    Object.assign(r, { from: a, to: b, pending: null });
  } else {
    Object.assign(r, { from: day, to: day, pending: day });
  }
  render();
}

function reportCalendar(win) {
  const r = ui.report;
  const today = localDay();
  const shownMonth = r.month ?? win.from.slice(0, 7) + '-01';
  const [y, m] = shownMonth.split('-').map(Number);
  const firstWeekday = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const label = new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const thisMonth = today.slice(0, 7);
  const nextAllowed = shownMonth.slice(0, 7) < thisMonth;
  const move = (n) => {
    const d = new Date(y, m - 1 + n, 1);
    r.month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    render();
  };
  const cells = [];
  for (let i = 0; i < firstWeekday; i += 1) cells.push(h('span', { class: 'cal-blank' }));
  for (let d = 1; d <= daysInMonth; d += 1) {
    const iso = `${shownMonth.slice(0, 7)}-${String(d).padStart(2, '0')}`;
    const future = iso > today;
    const inWindow = iso >= win.from && iso <= win.to;
    const edge = iso === win.from || iso === win.to;
    const classes = ['cal-day', inWindow ? 'in' : '', edge ? 'edge' : '', iso === today ? 'today' : ''].join(' ');
    cells.push(h('button', {
      class: classes.trim(), disabled: future, 'aria-label': shortDay(iso),
      'aria-pressed': String(inWindow), onclick: () => pickReportDay(iso),
    }, String(d)));
  }
  return h('div', { class: 'calendar' },
    h('div', { class: 'cal-head' },
      h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => move(-1) }, icon('prev', 18)),
      h('span', { class: 'cal-title' }, label),
      h('button', { class: 'icon-btn', 'aria-label': 'Next month', disabled: !nextAllowed, onclick: () => move(1) }, icon('next', 18))),
    h('div', { class: 'cal-grid cal-week' }, ...['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => h('span', {}, d))),
    h('div', { class: 'cal-grid' }, ...cells),
    h('p', { class: 'muted small cal-hint' }, r.pending ? `Now pick the last day, or double-click one day.` : 'Click a start day, then an end day. Double-click one day to see just that day.'));
}

function reportPanel(win) {
  const r = ui.report;
  return h('section', { class: 'card report-picker', role: 'dialog', 'aria-label': 'Choose dates' },
    h('div', { class: 'picker-presets' },
      ...REPORT_PRESETS.map((p) => h('button', {
        class: `picker-option${r.preset === p.key ? ' on' : ''}`,
        onclick: () => choosePreset(p.key),
      }, p.label)),
      h('button', { class: `picker-option${r.preset === 'custom' ? ' on' : ''}`, onclick: () => { r.preset = 'custom'; r.month = win.from.slice(0, 7) + '-01'; render(); } }, 'Pick dates')),
    h('div', { class: 'picker-cal' },
      reportCalendar(win),
      h('div', { class: 'picker-done' },
        h('button', { class: 'btn small', onclick: () => { r.open = false; r.pending = null; render(); } }, 'Done'))));
}

function reportsScreen() {
  const r = ui.report;
  const store = ctx.store;
  const win = reportWindow(store);
  const days = dayRange(win.from, win.to);
  // Beer, wine and liquor tabs only appear when the business has more than one kind of product.
  const sections = SECTION_ORDER.filter((s) => store.brandList.some((b) => (b.section ?? 'beer') === s));
  const picked = sections.length > 1 && sections.includes(r.section) ? r.section : null;
  const data = reportData(store, days, picked);
  // The daily chart has its own window: the last N days up to today, empty days included.
  const dailyN = r.dailyDays;
  const dailyRows = reportData(store, dayRange(addDays(localDay(), 1 - dailyN), localDay()), picked).dayRows;
  const net = data.totals.variance;
  // Same number of days, just before this window: is the week running hot or cold?
  const prev = reportData(store, dayRange(addDays(win.from, -days.length), addDays(win.from, -1)), picked).totals;
  const prevNet = prev.variance;
  // What's on hand now, for the order list (uses the products in the current tab).
  // Each product's par is its own, or the section default when it has none.
  const scope = store.brandList
    .filter((b) => !picked || (b.section ?? 'beer') === picked)
    .map((b) => ({ ...b, par: b.par ?? store.parDefault(b.section ?? 'beer') }));
  const stock = onHand(store, scope);
  const tile = (value, label, tone = '') => h('div', { class: `tile ${tone}` },
    h('span', { class: 'tile-value mono' }, value), h('span', { class: 'tile-label' }, label));
  const span = win.from === win.to ? shortDay(win.from) : `${shortDay(win.from)} to ${shortDay(win.to)}`;

  return screen(
    navBar('Reports', null, h('button', { class: 'linkish', onclick: () => go('count') }, 'Done')),
    h('div', { class: 'report-range' },
      h('button', { class: 'btn small range-trigger', 'aria-expanded': String(r.open), onclick: () => { r.open = !r.open; if (r.open && r.preset !== 'custom') r.month = win.from.slice(0, 7) + '-01'; render(); } },
        `${win.label}`, h('span', { class: 'range-caret', 'aria-hidden': 'true' }, r.open ? ' ▴' : ' ▾')),
      r.open ? reportPanel(win) : null),
    sections.length > 1
      ? segmented([{ id: 'all', label: 'All' }, ...sections.map((s) => ({ id: s, label: SECTIONS[s].title }))], picked ?? 'all',
        (id) => { r.section = id === 'all' ? null : id; render(); })
      : null,
    h('p', { class: 'muted small center' }, `${data.days} day${data.days === 1 ? '' : 's'} · ${span}`),
    h('div', { class: 'tiles' },
      tile(data.totals.sold, 'Bottles sold'),
      tile(`${net > 0 ? '+' : ''}${net}`, 'Net variance', net > 0 ? 'over' : net < 0 ? 'under' : ''),
      tile(`${data.completeDays}/${data.days}`, 'Days complete')),
    h('p', { class: 'muted small center' },
      `Previous ${days.length} day${days.length === 1 ? '' : 's'}: ${prev.sold} bottles sold, net variance ${prevNet > 0 ? '+' : ''}${prevNet}`),
    orderCard(stock),
    data.missing.length
      ? h('section', { class: 'card report-card warn-card' },
        h('h2', {}, 'Missing counts'),
        h('ul', { class: 'missing' }, ...data.missing.map((m) => h('li', {},
          `${dayFromString(m.day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}: ${m.gaps} count missing`))))
      : null,
    h('div', { class: 'report-grid' },
      h('section', { class: 'card report-card' },
        h('h2', {}, 'Units sold'),
        pieChart(bestSellers(data.beers))),
      h('section', { class: 'card report-card' },
        h('h2', {}, 'Variance'),
        varianceBars(biggestVariances(data.beers))),
      h('section', { class: 'card report-card wide' },
        h('h2', {}, 'Daily sales'),
        segmented([{ id: 7, label: '7 days' }, { id: 21, label: '21 days' }, { id: 30, label: '30 days' }], dailyN,
          (id) => { r.dailyDays = id; render(); }),
        dailyBars(dailyRows)),
      usageTable(biggestVariances(data.beers, 999))),
  );
}

/** What to order: products whose on-hand count is below their par. Par is set on the Products page. */
function orderCard(stock) {
  const anyPar = stock.rows.some((r) => r.b.par != null);
  if (!anyPar) {
    return h('section', { class: 'card report-card' },
      h('h2', {}, 'To order'),
      h('p', { class: 'muted small' }, 'Set par levels on the Products page to see what to order.'));
  }
  const asOf = stock.asOf ? `${shortDay(stock.asOf)} ${stock.session.toUpperCase()}` : null;
  const list = stock.rows
    .filter((r) => r.b.par != null && r.onHand < r.b.par)
    // Order whole bottles: 2.4 short of par means order 3.
    .map((r) => ({ name: r.b.name, onHand: r.onHand, par: r.b.par, order: Math.ceil(roundQty(r.b.par - r.onHand)) }))
    .sort((a, b) => b.order - a.order);
  return h('section', { class: 'card report-card' },
    h('h2', {}, asOf ? `To order · on hand ${asOf}` : 'To order'),
    list.length
      ? h('table', { class: 'usage-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'On hand'), h('th', { class: 'num' }, 'Par'), h('th', { class: 'num' }, 'Order'))),
        h('tbody', {}, ...list.map((r) => h('tr', {},
          h('td', {}, r.name),
          h('td', { class: 'mono num' }, String(r.onHand)),
          h('td', { class: 'mono num' }, String(r.par)),
          h('td', { class: 'mono num under' }, String(r.order))))))
      : h('p', { class: 'muted small' }, 'Everything is at or above par.'));
}

/** Usage, sales and variance per product, the same columns as the paper count sheet. */
function usageTable(list) {
  const cell = (v, cls = '') => h('td', { class: `mono num ${cls}` }, String(v));
  return h('section', { class: 'card report-card wide' },
    h('h2', {}, 'Usage and sales'),
    list.length
      ? h('table', { class: 'usage-table' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'Used'), h('th', { class: 'num' }, 'Sold'), h('th', { class: 'num' }, 'Variance'))),
        h('tbody', {}, ...list.map((b) => h('tr', {},
          h('td', {}, b.name),
          cell(b.used),
          cell(b.sold),
          cell(`${b.variance > 0 ? '+' : ''}${b.variance}`, b.variance > 0 ? 'over' : b.variance < 0 ? 'under' : '')))))
      : h('p', { class: 'muted small' }, 'No counts in this window yet.'));
}

// MARK: - Plan

// One plan for new subscriptions. It is the "unlimited" plan on the server (no area limit);
// "starter" is only kept for businesses that subscribed before (they stay on their old price).
const PLAN_PRICES = {
  unlimited: { month: 'US$29 a month', year: 'US$300 a year' },
};
const PLAN_NAMES = { trial: 'Free trial', starter: 'Starter', unlimited: 'BarBack Pro' };

/**
 * Which billing case a business is in:
 *  - 'billing': a Stripe subscription exists, so changes go through Stripe's billing page.
 *  - 'included': a paid plan with no Stripe subscription (businesses from before billing started).
 *  - 'choose': on the free trial or locked, so the owner picks a plan.
 * `billing` comes from the server; older servers don't send it, so fall back to the plan name.
 */
function billingCase(sub) {
  if (!sub) return 'choose';
  const paid = sub.plan === 'starter' || sub.plan === 'unlimited';
  if (sub.status === 'locked' || !paid) return 'choose';
  if (sub.billing === false) return 'included';
  return 'billing';
}

/** The Plan card, for the owner: status, plan choices and billing. */
function planSection(sub) {
  const kind = billingCase(sub);
  const body = kind === 'included'
    ? h('p', { class: 'muted small' }, 'This business was set up before paid plans started, so the plan is included at no charge. Nothing to manage.')
    : planPicker(kind);
  return h('section', { class: 'card form-card' },
    h('h2', {}, 'Plan'),
    h('p', {}, planText(sub)),
    body);
}

/** Plan buttons for the owner. Opens Stripe Checkout, or Stripe's billing page once a subscription exists. */
function planPicker(kind) {
  const business_id = ctx.store.state.businessId;
  let interval = ui.billingInterval ?? 'month';
  const error = h('p', { class: 'banner danger', style: 'display:none' });
  const showError = (e) => { error.textContent = e.message; error.style.display = ''; };
  const setBusy = (buttons, on) => buttons.forEach((b) => { b.disabled = on; });
  const startCheckout = async (plan, buttons) => {
    error.style.display = 'none';
    setBusy(buttons, true);
    try {
      const { url } = await ownerFunction('create-checkout', { business_id, plan, interval });
      location.href = url;
    } catch (e) {
      showError(e);
      setBusy(buttons, false);
    }
  };
  const openPortal = async (button) => {
    error.style.display = 'none';
    button.disabled = true;
    try {
      const { url } = await ownerFunction('customer-portal', { business_id });
      location.href = url;
    } catch (e) {
      showError(e);
      button.disabled = false;
    }
  };
  if (kind === 'billing') {
    return h('div', { class: 'plan-picker' },
      h('p', { class: 'muted small' }, 'Change your plan, cancel, or update your card in billing.'),
      h('button', { class: 'btn', onclick: (e) => openPortal(e.currentTarget) }, 'Manage billing'),
      error);
  }
  const planButtons = [];
  const option = (plan, label) => {
    const b = h('button', { class: 'btn primary', onclick: () => startCheckout(plan, planButtons) },
      `${label}: ${PLAN_PRICES[plan][interval]}`);
    planButtons.push(b);
    return b;
  };
  return h('div', { class: 'plan-picker' },
    segmented([{ id: 'month', label: 'Monthly' }, { id: 'year', label: 'Yearly' }], interval, (id) => { ui.billingInterval = id; render(); }),
    option('unlimited', 'Subscribe'),
    h('p', { class: 'muted small' }, 'One plan with everything: any number of areas and team members. Your trial keeps running until the first charge. Prices are in US dollars, plus tax where required.'),
    error);
}

/** Plain-language plan and trial status. */
function planText(sub) {
  if (!sub) return 'Checking your plan…';
  const names = PLAN_NAMES;
  if (sub.status === 'locked') return 'Your trial has ended. Counting is paused until a plan is active. You can still export everything below.';
  const fmt = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const paid = sub.plan === 'starter' || sub.plan === 'unlimited';
  if (paid && sub.status === 'trialing' && sub.trial_ends_at) {
    return `${names[sub.plan]} plan. Free trial until ${fmt(sub.trial_ends_at)}, then billing starts.`;
  }
  if (paid && sub.status === 'active') {
    if (sub.billing === false) return `${names[sub.plan]} plan, included.`;
    return `${names[sub.plan]} plan${sub.current_period_end ? `. Renews ${fmt(sub.current_period_end)}.` : '.'}`;
  }
  if (sub.status === 'trialing' && sub.trial_ends_at) {
    const days = Math.max(0, Math.ceil((new Date(sub.trial_ends_at) - new Date()) / 86400000));
    return `Free trial: ${days} day${days === 1 ? '' : 's'} left.`;
  }
  return `Plan: ${names[sub.plan] ?? sub.plan}.`;
}

// MARK: - Team (owner)

/** Loads the team and the invite link for the owner's Team card. */
async function loadTeam() {
  const bid = ctx.store.state.businessId;
  ui.team = { ...(ui.team ?? {}), loading: true, error: '' };
  try {
    const [members, invite] = await Promise.all([api.members(bid), api.getInvite(bid)]);
    ui.team = { members: members ?? [], invite, loaded: true, loading: false, error: '' };
  } catch (err) {
    ui.team = { ...(ui.team ?? {}), members: ui.team?.members ?? [], loaded: true, loading: false, error: messageFor(err) };
  }
  refresh();
}

function ago(iso) {
  if (!iso) return 'Not active yet';
  const mins = Math.round((Date.now() - new Date(iso)) / 60000);
  if (mins < 10) return 'Active now';
  if (mins < 60) return `Active ${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `Active ${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `Active ${days} day${days === 1 ? '' : 's'} ago`;
  return `Active ${fmtDate(iso)}`;
}

function inviteCard() {
  const bid = ctx.store.state.businessId;
  const invite = ui.team?.invite;
  const make = async (button, replacing) => {
    if (replacing) {
      const ok = await confirmDialog({
        title: 'Make a new invite link?',
        body: 'The current link stops working. Anyone already on the team stays on it.',
        action: 'New Link',
      });
      if (!ok) return;
    }
    busy(button, 'Creating…');
    try {
      ui.team.invite = await api.newInvite(bid);
    } catch (err) {
      ui.team.error = messageFor(err);
    }
    render();
  };
  const turnOff = async () => {
    const ok = await confirmDialog({
      title: 'Turn off the invite link?',
      body: 'Nobody new can join until you make a new link. Everyone already on the team stays on it.',
      action: 'Turn Off',
    });
    if (!ok) return;
    try {
      await api.turnOffInvite(bid);
      ui.team.invite = null;
    } catch (err) {
      ui.team.error = messageFor(err);
    }
    render();
  };
  if (!invite) {
    const button = h('button', { class: 'btn primary', onclick: (e) => make(e.currentTarget, false) }, 'Create invite link');
    return h('div', { class: 'invite-card' },
      h('p', { class: 'muted small' }, 'No invite link is on, so nobody new can join.'),
      button);
  }
  const link = inviteLink(invite.token);
  return h('div', { class: 'invite-card' },
    h('div', { class: 'invite-link' }, link),
    h('div', { class: 'copy-pair' }, copyButton('Copy link', link, 'Copied'), shareButton(link)),
    h('p', { class: 'muted small' }, `Works until ${fmtDate(invite.expires_at)}. Anyone who opens it signs in and joins, so share it only with your team.`),
    h('div', { class: 'row-inline' },
      h('button', { class: 'linkish', onclick: (e) => make(e.currentTarget, true) }, 'New link'),
      h('button', { class: 'linkish', onclick: turnOff }, 'Turn off')));
}

function memberRow(m) {
  const bid = ctx.store.state.businessId;
  const remove = async (button) => {
    const who = m.name || m.email || 'this person';
    const ok = await confirmDialog({
      title: `Remove ${who}?`,
      body: `${who} loses access straight away, and their device forgets this business at its next sync. Counts they entered are kept.`,
      action: 'Remove', danger: true,
    });
    if (!ok) return;
    busy(button, 'Removing…');
    try {
      await api.removeMember(bid, m.user_id);
      ui.team.members = ui.team.members.filter((x) => x.user_id !== m.user_id);
    } catch (err) {
      ui.team.error = messageFor(err);
    }
    render();
  };
  return h('li', { class: 'member' },
    h('div', { class: 'member-who' },
      h('span', { class: 'member-name' }, m.name || m.email || 'Unnamed', m.me ? ' (you)' : ''),
      h('small', { class: 'muted' }, [m.name ? m.email : null, m.role === 'owner' ? 'Owner' : ago(m.last_seen_at)].filter(Boolean).join(' · '))),
    m.role === 'staff'
      ? h('button', { class: 'btn small danger', onclick: (e) => remove(e.currentTarget) }, 'Remove')
      : null);
}

function teamSection() {
  if (!ui.team?.loaded && !ui.team?.loading) loadTeam();
  const t = ui.team ?? {};
  return h('section', { class: 'card form-card' },
    h('h2', {}, 'Team'),
    h('h3', { class: 'sub-h' }, 'Invite link'),
    t.loaded ? inviteCard() : h('p', { class: 'muted small' }, 'Loading…'),
    h('h3', { class: 'sub-h' }, `People${t.members?.length ? ` · ${t.members.length}` : ''}`),
    t.loaded
      ? h('ul', { class: 'member-list' }, ...(t.members ?? []).map(memberRow))
      : null,
    t.error ? h('p', { class: 'error', role: 'alert' }, t.error) : null,
    h('p', { class: 'muted small' }, 'Remove someone when they leave. Everyone else stays signed in.'));
}

// MARK: - Business & team

function businessScreen() {
  const { store, engine } = ctx;
  const s = store.state;
  const owner = engine.isOwner;
  const user = currentUser();

  const nameInput = h('input', {
    type: 'text', value: s.businessName ?? '', maxlength: MAX_BUSINESS_NAME,
    placeholder: 'Business name', 'aria-label': 'Business name', enterkeyhint: 'done',
    onchange: (e) => {
      if (!engine.setBusinessName(e.target.value)) e.target.value = s.businessName ?? '';
    },
  });
  const userInput = h('input', {
    type: 'text', value: s.userName ?? '', maxlength: MAX_PERSON_NAME,
    placeholder: 'Your name', 'aria-label': 'Your name', enterkeyhint: 'done',
    onchange: (e) => {
      const clean = cleanText(e.target.value, MAX_PERSON_NAME);
      if (clean) engine.setMyName(clean);
      e.target.value = store.state.userName;
    },
  });

  const last = s.lastSynced
    ? new Date(s.lastSynced).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Never';

  // Switch business: only offered when this account belongs to more than one.
  if (user && !ui.businessesLoaded) {
    ui.businessesLoaded = true;
    api.myBusinesses().then((list) => { ui.businesses = list ?? []; refresh(); }).catch(() => { ui.businessesLoaded = false; });
  }

  return screen(
    navBar('Business & Team', null, h('button', { class: 'linkish', onclick: () => go(homeView()) }, 'Done')),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Business name'),
      owner ? nameInput : h('p', {}, s.businessName || 'Unnamed business'),
      h('p', { class: 'muted small' }, owner ? 'Shown at the top of the screen for everyone on your team.' : 'Only the owner can change the name.'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Your name'),
      userInput,
      h('p', { class: 'muted small' }, 'Shown next to the counts you enter, so your team can see who counted what.'),
    ),
    owner ? planSection(engine.subscription) : null,
    owner ? teamSection() : null,
    owner ? dataSection() : null,
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Sync'),
      h('p', {}, `Status: ${statusText()}`),
      engine.error ? h('p', { class: 'muted small', style: 'word-break: break-word' }, `Error: ${engine.error}`) : null,
      h('p', { class: 'muted small' }, `Last synced: ${last}`),
      h('button', { class: 'btn', onclick: () => engine.syncNow() }, 'Sync Now'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Account'),
      h('p', {}, user?.email ?? ''),
      h('p', { class: 'muted small' }, owner ? 'You own this business.' : 'You\'re on this team.'),
      ui.businesses.length > 1
        ? h('button', { class: 'btn', onclick: () => go('pick') }, 'Switch business')
        : null,
      h('button', { class: 'btn', onclick: confirmSignOut }, 'Sign out'),
      h('p', { class: 'muted small' }, 'Signing out removes this business from this device until you sign in again.'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Danger zone'),
      owner
        ? [
          h('button', {
            class: 'btn danger', onclick: async () => {
              const ok = await confirmDialog({
                title: 'Delete this business?',
                body: 'All beers and counts will be permanently deleted for everyone on the team. This can\'t be undone. Use Export everything first if you want to keep a copy.',
                action: 'Delete Forever', danger: true, typeToConfirm: 'DELETE',
              });
              if (!ok) return;
              try {
                await engine.deleteBusiness();
                ui.team = null;
                ui.businessesLoaded = false;
                go('home');
              } catch (err) {
                setError(messageFor(err));
              }
            },
          }, 'Delete Business'),
          h('p', { class: 'muted small' }, 'Permanently deletes this business, its beer list and all counts, for everyone.'),
        ]
        : [
          h('button', {
            class: 'btn danger', onclick: async () => {
              const ok = await confirmDialog({
                title: `Leave ${s.businessName || 'this team'}?`,
                body: 'You lose access, and this device forgets the business. Counts you entered stay with the team. To come back, ask the owner for the invite link.',
                action: 'Leave Team', danger: true,
              });
              if (!ok) return;
              try {
                await engine.leaveTeam();
                ui.businessesLoaded = false;
                go('home');
              } catch (err) {
                setError(messageFor(err));
              }
            },
          }, 'Leave Team'),
        ],
    ),
    errorLine(),
  );
}
