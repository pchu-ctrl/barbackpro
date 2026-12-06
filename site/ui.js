// Every screen. Text from users is always added as text (never as HTML).
import {
  SESSION_AREAS, AREAS, UNITS, SECTIONS, SECTION_ORDER, sectionUnits, tallyTotal, tallyIsEmpty,
  localDay, addDays, dayFromString, cleanText,
} from './model.js';
import { formatCode, isWellFormed, normalizeCode } from './codes.js';
import { MAX_BUSINESS_NAME, MAX_PERSON_NAME } from './config.js';
import { dayReport, buildWorkbook } from './report.js';
import { readBeerNames, planImport } from './importer.js';
import { STATUS, MembershipError } from './sync.js';
import { SyncError } from './api.js';
import { loadSession, currentUser, sendSignInLink, finishSignInFromUrl, ownerRpc, signOut, ownerFunction, googleSignInUrl } from './auth.js';
import { weekData, bestSellers, biggestVariances, pieChart, varianceBars, dailyBars } from './reports.js';

const ctx = { store: null, engine: null };
const ui = {
  view: 'home',            // home | name | created | join | count | beers | business | newcode
  createdCode: null,
  createdMode: 'new',      // new | rotated
  day: localDay(),
  session: new Date().getHours() < 15 ? 'am' : 'pm',
  area: 'kegRoom',
  error: '',
  editingBeer: null,
  focus: null,
  pendingRender: false,
  nameSheetOpen: false,
  saveFailed: false,
  inviteCode: null,       // from an invite link: https://…/#join=CODE
  creating: false,        // true while a new business is being created
  collapsed: new Set(),   // sections folded up on the count screen
  drawer: false,          // sidebar open
  owner: { businesses: [], sent: '', error: '' },  // owner sign-in state
  addSection: 'beer',     // section new beers are added to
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

/** Creates the business (the trial starts now) and makes the signed-in person its owner. */
async function startTrial(name) {
  const code = await ctx.engine.setUpNewBusiness(name);
  await claimIfOwnerless();
  return code;
}

const SETUP_STEPS = [
  'Creating your business',
  'Starting your 30-day free trial',
  'Making you the owner',
  'Generating your team code',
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
      if (i === 1) ui.createdCode = await work; // The trial and the owner exist once this returns.
      ui.setup.done = i + 1;
      render();
    }
    ui.createdMode = 'new';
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

/** Owners see how long the trial has left, and a way to choose a plan. Not shown to the team. */
function trialBanner() {
  const sub = ctx.engine?.subscription;
  if (!currentUser() || !ctx.engine?.isMember || ['business', 'setup', 'created'].includes(ui.view)) return null;
  if (!sub || sub.status !== 'trialing' || !sub.trial_ends_at) return null;
  const days = Math.max(0, Math.ceil((new Date(sub.trial_ends_at) - new Date()) / 86400000));
  return h('button', { class: 'banner trial-banner', onclick: () => go('business') },
    `Free trial: ${days} day${days === 1 ? '' : 's'} left. Choose a plan`);
}

/** Signed in, on a device that has the business's code: claims the business if nobody owns it yet. */
async function claimIfOwnerless() {
  const code = ctx.store?.state.code;
  if (!currentUser() || !code) return false;
  try {
    await ownerRpc('claim_business', { code });
    return true;
  } catch {
    // Already owned by someone else, or the code isn't valid. The owner screen shows the status.
    return false;
  }
}

export function init({ store, engine }) {
  ui.collapsed = loadCollapsed();
  loadSession().then(async () => {
    try {
      if (await finishSignInFromUrl()) ui.view = engine.isMember ? 'owner' : ui.view;
    } catch (err) {
      ui.owner.error = err.message;
      ui.view = engine.isMember ? 'owner' : ui.view;
    }
    // Signed in after asking to start a trial: create the business now, from the name they gave.
    const pending = readPending();
    if (pending && currentUser() && !engine.isMember) {
      clearPending();
      await runSetup(pending);
    }
    // Signed in on a device that has this business: make the signed-in person its owner, no extra step.
    if (await claimIfOwnerless() && ui.view === 'owner') ui.view = 'business';
    await loadOwnerData();
    refresh();
  });
  ctx.store = store;
  ctx.engine = engine;
  ui.view = engine.isMember ? (isDesktop() ? 'reports' : 'count') : 'home';
  const invite = readInvite();
  if (invite) {
    if (engine.isMember) clearInviteHash();
    else if (isWellFormed(invite)) {
      ui.inviteCode = normalizeCode(invite);
      ui.view = 'invite';
    }
  }

  store.subscribe(refresh);
  window.matchMedia('(min-width: 900px)').addEventListener('change', () => render());
  engine.subscribe(() => {
    if (engine.isMember && engine.status === STATUS.INVALID && ui.view === 'count') {
      ui.view = 'newcode';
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
  if (!member && ['count', 'beers', 'business', 'newcode', 'reports', 'areas', 'owner'].includes(ui.view)) ui.view = 'home';
  if (member && !ui.creating && ['home', 'name', 'join'].includes(ui.view)) ui.view = 'count';
  if (member && !validArea()) ensureArea();

  const screens = {
    home: welcomeScreen,
    name: nameScreen,
    setup: setupScreen,
    created: createdScreen,
    join: joinScreen,
    newcode: newCodeScreen,
    invite: inviteScreen,
    count: countScreen,
    beers: beersScreen,
    reports: reportsScreen,
    areas: areasScreen,
    owner: ownerScreen,
    business: businessScreen,
  };
  const page = screens[ui.view]();
  const trial = trialBanner();
  if (trial) page.prepend(trial);
  // Ease in only when the screen changes, not on every redraw while counting.
  const screenKey = ui.view === 'count' ? `count:${ui.area}` : ui.view;
  if (screenKey !== lastScreenKey) page.classList.add('enter');
  lastScreenKey = screenKey;
  const focused = ['setup', 'created'].includes(ui.view); // Setup stays full screen, without the dashboard around it.
  $('#app').replaceChildren(isDesktop() && ctx.engine.isMember && !focused ? desktopShell(page) : page);

  if (member && ui.view === 'count' && !store.state.userName) openNameSheet();
  if (ui.focus) {
    const el = $('#app').querySelector(ui.focus) ?? document.querySelector(ui.focus);
    ui.focus = null;
    if (el) {
      el.focus();
      el.select?.();
    }
  }
}

// MARK: - Desktop dashboard shell

const isDesktop = () => window.matchMedia('(min-width: 900px)').matches;

// One image element, reused on every redraw. Making a new <img> each time flickers while it decodes.
let logoEl = null;
const shellLogo = () => {
  if (!logoEl) logoEl = h('img', { class: 'shell-logo', src: 'icon-192.png', alt: '', width: 32, height: 32 });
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
        h('button', { class: `pill ${engine.status}`, onclick: () => go('business') }, statusText()),
        h('button', { class: 'btn', onclick: () => exportReport(last7) }, 'Export Excel'))),
    h('nav', { class: 'shell-side', 'aria-label': 'Main' },
      section('Overview'),
      item('Reports', ui.view === 'reports', () => go('reports')),
      section('Counts'),
      ...store.areaList.map((a) => item(a.name, ui.view === 'count' && ui.area === a.id, () => showArea(a.id))),
      section('Business'),
      item('Deliveries', ui.view === 'count' && ui.area === 'delivered', () => showArea('delivered')),
      item('Sales', ui.view === 'count' && ui.area === 'sales', () => showArea('sales')),
      section('Manage'),
      item('Products', ui.view === 'beers', () => go('beers')),
      item('Areas', ui.view === 'areas', () => go('areas')),
      item('Business & Code', ui.view === 'business', () => go('business'))),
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
    if (err.kind === 'invalidCode') return 'Invalid business code. Check the code and try again.';
    if (err.kind === 'offline') return 'No connection to the server. Connect to the internet and try again.';
    return `Server error: ${err.message}`;
  }
  return err?.message || 'Something went wrong.';
}

// MARK: - Welcome

function welcomeScreen() {
  const step = (...parts) => h('li', {}, ...parts);
  return screen(
    h('section', { class: 'home' },
      h('img', { class: 'logo', src: 'icon-512.png', alt: '', width: 120, height: 120 }),
      h('h1', { class: 'brand' }, 'BarBack Pro'),
      h('p', { class: 'tagline' }, 'Effortless beer counts, synced across your team')),
    h('div', { class: 'stack home-actions' },
      h('button', { class: 'btn primary big', onclick: () => go('name') }, 'Start free trial'),
      h('button', { class: 'btn big', onclick: () => go('join') }, 'Join with a code')),
    h('section', { class: 'card how' },
      h('h2', {}, 'How it works'),
      h('ol', { class: 'steps-list' },
        step('Sign in with email or Google and name your business. Copy the code and share it with your team. ', h('strong', {}, 'Free for 30 days, no card needed.')),
        step('Counts sync across every phone that uses the same code.'),
        step('Tap ', icon('dots', 16), ' in the top left, choose ', h('strong', {}, 'Edit Products'), ', then tap ', icon('download', 16), ' to import your beer list.'),
        step('If someone leaves the team, tap ', icon('dots', 16), ' in the top left, choose ', h('strong', {}, 'Business & Code'), ', then ', h('strong', {}, 'Rotate Code'), '. Share the new code with your team. All counts stay synced.'))),
  );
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
      ui.owner.intro = 'Sign in to start your 30-day free trial. No card needed.';
      ui.owner.error = '';
      go('owner');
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
    navBar('', backButton('Back', () => go('home'))),
    h('h2', { class: 'big-title' }, 'Name your business'),
    h('p', { class: 'muted' }, 'It shows at the top of the screen on every phone in your team. You can change it later on the Business screen.'),
    h('label', { class: 'field' }, h('span', {}, 'Business name'), input),
    errorLine(),
    button,
  );
}

function createdScreen() {
  const code = ui.createdCode;
  const rotated = ui.createdMode === 'rotated';
  const copyBtn = (label, text, done) => h('button', {
    class: 'btn', onclick: async (e) => {
      const btn = e.currentTarget;
      const ok = await copyText(text);
      btn.replaceChildren(icon(ok ? 'check' : 'x', 16), ok ? ` ${done}` : ' Copy failed');
      btn.classList.toggle('copied', ok);
    },
  }, icon('copy', 16), ` ${label}`);
  return screen(
    rotated ? navBar('New code') : null,
    h('section', { class: 'setup' },
      h('p', { class: 'setup-kicker' }, rotated ? 'Code changed' : 'Last step'),
      h('h2', { class: 'big-title' }, rotated ? 'Share the new code' : 'Invite your team'),
      h('p', { class: 'muted' }, rotated
        ? 'The old code no longer works. Every other phone will ask for this new code once. All beers and counts are kept.'
        : 'Your team joins with this code. They don\'t need an account, and everyone sees the same counts.'),
      h('div', { class: 'code-panel' },
        h('span', { class: 'code-label' }, 'Team code'),
        h('div', { class: 'code-big', 'aria-label': 'Team code' }, formatCode(code))),
      h('div', { class: 'copy-pair' },
        copyBtn('Copy code', formatCode(code), 'Code copied'),
        copyBtn('Copy invite link', inviteLink(code), 'Link copied')),
      h('p', { class: 'muted small' }, 'The invite link opens the app, asks for a name and joins the team. You can find the code again under Business & Code.'),
      h('button', { class: 'btn primary big', onclick: () => go(isDesktop() ? 'reports' : 'count') },
        rotated ? 'Done' : 'Go to my dashboard')),
  );
}

function joinScreen() {
  const input = h('input', {
    type: 'text', placeholder: 'ABCD-EFGH-IJKL-…', autocapitalize: 'characters',
    autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Master code', enterkeyhint: 'go',
  });
  input.addEventListener('input', () => {
    const formatted = formatCode(input.value);
    if (formatted !== input.value) input.value = formatted;
    button.disabled = !isWellFormed(input.value);
  });
  const paste = h('button', {
    class: 'btn', onclick: async () => {
      try {
        input.value = formatCode(await navigator.clipboard.readText());
        input.dispatchEvent(new Event('input'));
      } catch {
        ui.error = 'Couldn\'t read the clipboard. Long-press the box and paste the code instead.';
        render();
      }
    },
  }, 'Paste');
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Join');
  button.addEventListener('click', async () => {
    busy(button, 'Joining…');
    try {
      await ctx.engine.join(input.value);
      ui.error = '';
      ui.view = 'count';
      render();
    } catch (err) {
      unbusy(button);
      setError(messageFor(err));
    }
  });
  ui.focus = 'input[aria-label="Master code"]';
  return screen(
    navBar('', backButton('Back', () => go('home'))),
    h('h2', { class: 'big-title' }, 'Join with a code'),
    h('p', { class: 'muted' }, 'Enter the master code from a phone that already uses this business. Joining replaces the beers and counts on this phone with the business\'s.'),
    h('label', { class: 'field' }, h('span', {}, 'Master code'),
      h('div', { class: 'row-inline' }, input, paste)),
    errorLine(),
    button,
  );
}

/** Reads the code from an invite link: https://…/#join=CODE (the part after # is never sent to the server). */
function readInvite() {
  const m = location.hash.match(/^#join=(.+)$/);
  return m ? normalizeCode(decodeURIComponent(m[1])) : null;
}

function clearInviteHash() {
  history.replaceState(null, '', location.pathname + location.search);
}

function inviteLink(code) {
  return `${location.origin}${location.pathname}#join=${normalizeCode(code)}`;
}

function inviteScreen() {
  const { store } = ctx;
  const hasData = store.brandList.length > 0 || store.counts.size > 0;
  const nameInput = h('input', {
    type: 'text', maxlength: MAX_PERSON_NAME, placeholder: 'e.g. Alex',
    autocomplete: 'given-name', enterkeyhint: 'go', 'aria-label': 'Your name',
  });
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Join');
  nameInput.addEventListener('input', () => { button.disabled = !cleanText(nameInput.value, MAX_PERSON_NAME); });
  const submit = async () => {
    busy(button, 'Joining…');
    try {
      await ctx.engine.join(ui.inviteCode);
      ctx.store.setUserName(nameInput.value);
      ui.inviteCode = null;
      ui.error = '';
      clearInviteHash();
      ui.view = 'count';
      render();
    } catch (err) {
      unbusy(button);
      setError(messageFor(err));
    }
  };
  button.addEventListener('click', submit);
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) submit(); });
  ui.focus = 'input[aria-label="Your name"]';
  return screen(
    h('section', { class: 'home' },
      h('img', { class: 'logo', src: 'icon-512.png', alt: '', width: 96, height: 96 }),
      h('h1', { class: 'brand' }, "You're invited"),
      h('p', { class: 'tagline' }, 'Enter your name to join the team. The counts you enter will show your name.')),
    h('div', { class: 'card form-card' }, h('label', { class: 'field' }, h('span', {}, 'Your name'), nameInput)),
    hasData
      ? h('p', { class: 'warning' }, `This phone has ${store.brandList.length} beers and counts from before. Joining replaces them with the business's.`)
      : null,
    errorLine(),
    button,
    h('button', {
      class: 'linkish center', onclick: () => {
        ui.inviteCode = null;
        clearInviteHash();
        go('home');
      },
    }, 'Cancel'),
  );
}

function newCodeScreen() {
  const input = h('input', {
    type: 'text', placeholder: 'ABCD-EFGH-IJKL-…', autocapitalize: 'characters',
    autocomplete: 'off', spellcheck: 'false', 'aria-label': 'New master code',
  });
  input.addEventListener('input', () => {
    const formatted = formatCode(input.value);
    if (formatted !== input.value) input.value = formatted;
    button.disabled = !isWellFormed(input.value);
  });
  const button = h('button', { class: 'btn primary big', disabled: true }, 'Continue');
  button.addEventListener('click', async () => {
    busy(button, 'Checking…');
    try {
      await ctx.engine.enterNewCode(input.value);
      ui.error = '';
      ui.view = 'count';
      render();
    } catch (err) {
      unbusy(button);
      setError(messageFor(err));
    }
  });
  ui.focus = 'input[aria-label="New master code"]';
  return screen(
    navBar('Invalid business code'),
    h('p', { class: 'warning' }, 'This business\'s code was changed on another phone. Ask the person who rotated it for the new code, then enter it here. Your counts are kept.'),
    h('label', { class: 'field' }, h('span', {}, 'New master code'), input),
    errorLine(),
    button,
    h('button', {
      class: 'linkish danger center', onclick: () => {
        ctx.engine.leaveBusiness();
        go('home');
      },
    }, 'Remove This Device'),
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
      const secTotal = items.reduce((n, x) => n + tallyTotal(x.t, sec), 0);
      total += secTotal;
      entered += items.filter((x) => !tallyIsEmpty(x.t)).length;
      const collapsed = ui.collapsed.has(sec);
      return h('section', { class: 'card count-card' },
        sectionHead(sec, secTotal, collapsed),
        collapsed ? null : h('div', {}, colHead(sec), ...items.map((x) => beerRow(x.b, x.t, session))));
    }).filter(Boolean);
    return { blocks, total, entered };
  };
  const footer = (r) => h('footer', { class: 'count-footer' },
    h('span', {}, `Entered ${r.entered}/${brands.length}`),
    h('span', { class: 'mono' }, `Total ${r.total}`));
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
    body = h('button', { class: 'btn primary big add-beers', onclick: () => go('beers') }, 'Add Beers');
  }

  return countScreenEl(
    h('header', { class: 'topbar' },
      h('button', { class: 'icon-btn', 'aria-label': 'Open sidebar', onclick: () => { ui.drawer = true; render(); } }, icon('menu', 22)),
      h('h1', { class: 'title' }, store.state.businessName || 'Beer Count'),
      h('button', { class: `pill ${engine.status}`, onclick: () => go('business') }, statusText())),
    engine.status === STATUS.INVALID
      ? h('button', { class: 'banner danger', onclick: () => go('newcode') }, 'Invalid business code. Tap to enter the new one.')
      : null,
    engine.status === STATUS.LOCKED
      ? h('button', { class: 'banner danger', onclick: () => go('business') },
        'Your trial has ended. Counts are saved on this phone. Ask the owner to choose a plan to keep syncing.')
      : null,
    ui.saveFailed
      ? h('p', { class: 'banner danger' }, 'Changes couldn\'t be saved on this phone. Free up some storage, then keep counting.')
      : null,
    h('h2', { class: 'area-title' }, areaTitle(ui.area)),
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
      h('h3', {}, 'Areas'),
      ...store.areaList.map((a) => item(a.name, null, ui.area === a.id, () => setArea(a.id))),
      h('button', { class: 'side-add', onclick: goTo('areas') }, 'Manage areas'),
      h('h3', {}, 'Business'),
      item('Deliveries', null, ui.area === 'delivered', () => setArea('delivered')),
      item('Sales', null, ui.area === 'sales', () => setArea('sales')),
      h('h3', {}, 'More'),
      link('Edit Products', goTo('beers')),
      link('Reports', goTo('reports')),
      link('Business & Code', goTo('business')),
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
      })));
}

/** Selects an area or one of the two business-wide tabs. Deliveries are AM, Sales are PM. */
function setArea(id) {
  ui.area = id;
  if (id === 'delivered') ui.session = 'am';
  if (id === 'sales') ui.session = 'pm';
  ui.drawer = false;
  render();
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
      ui.error = 'Upgrade to Unlimited to add more areas.';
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

function beerRow(beer, t, session = ui.session) {
  const total = tallyTotal(t, beer.section);
  return h('div', { class: 'row' },
    h('span', { class: 'beer' }, beer.name),
    ...sectionUnits(beer.section).map((u) => counter(beer, u, t[u.id], session)),
    h('span', { class: `tot mono${total ? '' : ' zero'}` }, total));
}

/** Header of a section on the count screen. Tap to fold it up or open it. */
function sectionHead(section, total, collapsed) {
  return h('button', {
    class: 'section-head', 'aria-expanded': String(!collapsed),
    onclick: () => toggleSection(section),
  },
    h('span', { class: 'chev' }, collapsed ? '▸' : '▾'),
    h('span', { class: 'section-title' }, SECTIONS[section].title),
    h('span', { class: 'mono muted' }, `${total}`));
}

function colHead(section) {
  return h('div', { class: 'col-head' },
    h('span', { class: 'col-beer' }, SECTIONS[section].title.toUpperCase()),
    ...sectionUnits(section).map((u) => h('span', { class: 'col-unit' }, u.short)),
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

/** The iPhone's vertical + / count / − control. */
function counter(beer, unit, value, session = ui.session) {
  const { store } = ctx;
  const adjust = (delta) => store.adjust(ui.day, session, ui.area, beer.id, unit.id, delta);
  return h('div', { class: 'counter' },
    h('button', { class: 'plus', 'aria-label': `Add one ${unit.label}, ${beer.name}`, onclick: () => adjust(1) }, '+'),
    h('input', {
      type: 'number', inputmode: 'numeric', min: '0', value: String(value),
      class: value ? '' : 'zero', 'aria-label': `${beer.name}, ${unit.label}`,
      onfocus: (e) => e.target.select(),
      onchange: (e) => {
        const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
        e.target.value = String(n);
        store.setTally(ui.day, session, ui.area, beer.id, { ...store.tally(ui.day, session, ui.area, beer.id), [unit.id]: n });
      },
    }),
    h('button', { class: 'minus', disabled: value === 0, 'aria-label': `Remove one ${unit.label}, ${beer.name}`, onclick: () => adjust(-1) }, '−'));
}

function statusText() {
  const { store, engine } = ctx;
  const pending = store.pendingCount;
  switch (engine.status) {
    case STATUS.SYNCING: return 'Syncing…';
    case STATUS.OFFLINE: return pending ? `Offline · ${pending} saved` : 'Offline';
    case STATUS.INVALID: return 'Invalid code';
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

async function exportReport(days) {
  try {
    const reports = days.map((d) => dayReport(ctx.store, d));
    const bytes = buildWorkbook(reports);
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const name = days.length > 1
      ? `Beer Counts ${days[0]} to ${days[days.length - 1]}.xlsx`
      : `Beer Counts ${days[0]}.xlsx`;
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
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
    ctx.store.setUserName(input.value);
    ui.nameSheetOpen = false;
    closeSheet();
    render();
  };
  button.addEventListener('click', save);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !button.disabled) save(); });
  openSheet(h('div', { class: 'menu' },
    h('h2', {}, 'What\'s your name?'),
    h('p', { class: 'muted' }, 'It\'s saved with the counts you enter, so your team can see who counted what. You can change it later on the Business screen.'),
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

  const groups = SECTION_ORDER.map((sec) => {
    const items = list.filter((b) => (b.section ?? 'beer') === sec);
    if (!items.length) return null;
    return h('section', { class: 'card list-card' },
      h('div', { class: 'list-head' }, SECTIONS[sec].title, h('span', { class: 'muted' }, ` · ${items.length}`)),
      ...items.map((b, i) => beerEditRow(b, i, items.length)));
  }).filter(Boolean);

  return screen(
    navBar('Edit Products', null, h('button', { class: 'linkish', onclick: () => go('count') }, 'Done')),
    h('p', { class: 'muted' }, 'Beer, wine and liquor each have their own list. Use the arrows to set the order within a list. Deleting an item removes it from future reports.'),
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

function beerEditRow(beer, index, count) {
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

  return h('div', { class: 'edit-row' },
    nameEl,
    h('div', { class: 'edit-tools' },
      h('button', { class: 'sq', 'aria-label': 'Move up', disabled: index === 0, onclick: () => { store.moveBeer(beer.id, -1); } }, icon('up', 16)),
      h('button', { class: 'sq', 'aria-label': 'Move down', disabled: index === count - 1, onclick: () => { store.moveBeer(beer.id, 1); } }, icon('down', 16)),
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

function reportsScreen() {
  const data = weekData(ctx.store);
  const from = dayFromString(data.from).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const to = dayFromString(data.to).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const net = data.totals.variance;
  const tile = (value, label, tone = '') => h('div', { class: `tile ${tone}` },
    h('span', { class: 'tile-value mono' }, value), h('span', { class: 'tile-label' }, label));

  return screen(
    navBar('Reports', null, h('button', { class: 'linkish', onclick: () => go('count') }, 'Done')),
    h('p', { class: 'muted small center' }, `Last ${data.days} days · ${from} to ${to}`),
    h('div', { class: 'tiles' },
      tile(data.totals.sold, 'Bottles sold'),
      tile(`${net > 0 ? '+' : ''}${net}`, 'Net variance', net > 0 ? 'over' : net < 0 ? 'under' : ''),
      tile(`${data.completeDays}/${data.days}`, 'Days complete')),
    data.missing.length
      ? h('section', { class: 'card report-card warn-card' },
        h('h2', {}, 'Missing counts'),
        h('ul', { class: 'missing' }, ...data.missing.map((m) => h('li', {},
          `${dayFromString(m.day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}: ${m.gaps} count missing`))))
      : null,
    h('div', { class: 'report-grid' },
      h('section', { class: 'card report-card' },
        h('h2', {}, 'Best sellers'),
        h('p', { class: 'muted small' }, 'Share of bottles sold'),
        pieChart(bestSellers(data.beers))),
      h('section', { class: 'card report-card' },
        h('h2', {}, 'Variance by beer'),
        h('p', { class: 'muted small' }, 'Usage minus sales. Red means more was used than sold, teal means less.'),
        varianceBars(biggestVariances(data.beers))),
      h('section', { class: 'card report-card wide' },
        h('h2', {}, 'Bottles sold per day'),
        h('p', { class: 'muted small' }, 'A flat line means no sales were counted that day.'),
        dailyBars(data.dayRows))),
  );
}

// MARK: - Plan

const PLAN_PRICES = {
  starter: { month: '$10 a month', year: '$100 a year' },
  unlimited: { month: '$25 a month', year: '$250 a year' },
};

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

/** Is the signed-in person this business's owner? null while that's still being checked. */
function ownsThisBusiness() {
  if (!currentUser()) return false;
  if (!ui.owner.loaded) return null;
  return ui.owner.businesses.some((b) => b.id === ctx.store.state.businessId);
}

/** The Plan card: status for everyone, plan choices and billing for the owner only. */
function planSection(code, sub) {
  const user = currentUser();
  const owner = ownsThisBusiness();
  const kind = billingCase(sub);
  const signOutLink = h('button', {
    class: 'linkish', onclick: async () => {
      await signOut();
      ui.owner = { businesses: [], sent: '', error: '', loaded: false };
      render();
    },
  }, 'Sign out');
  const signedInLine = user
    ? h('p', { class: 'muted small signed-in' }, `Signed in as ${user.email} · `, signOutLink)
    : null;

  let body;
  if (!user) {
    body = [
      h('p', { class: 'muted small' }, 'Only the business owner can choose a plan or manage billing. Your team never needs to sign in.'),
      h('button', { class: 'btn', onclick: openOwner }, 'Owner sign-in'),
    ];
  } else if (owner === false) {
    body = [h('p', { class: 'muted small' }, 'This account doesn\'t own this business. Sign out and sign in with the owner\'s email to manage the plan.')];
  } else if (kind === 'included') {
    body = [h('p', { class: 'muted small' }, 'This business was set up before paid plans started, so the plan is included at no charge. Nothing to manage.')];
  } else {
    body = [planPicker(code, kind)];
  }
  return h('section', { class: 'card form-card' },
    h('h2', {}, 'Plan'),
    h('p', {}, planText(sub)),
    ...body,
    signedInLine);
}

/** Plan buttons for the owner. Opens Stripe Checkout, or Stripe's billing page once a subscription exists. */
function planPicker(code, kind) {
  let interval = ui.billingInterval ?? 'month';
  const error = h('p', { class: 'banner danger', style: 'display:none' });
  const showError = (e) => { error.textContent = e.message; error.style.display = ''; };
  const busy = (buttons, on) => buttons.forEach((b) => { b.disabled = on; });
  const startCheckout = async (plan, buttons) => {
    error.style.display = 'none';
    busy(buttons, true);
    try {
      const { url } = await ownerFunction('create-checkout', { code, plan, interval });
      location.href = url;
    } catch (e) {
      showError(e);
      busy(buttons, false);
    }
  };
  const openPortal = async (button) => {
    error.style.display = 'none';
    button.disabled = true;
    try {
      const { url } = await ownerFunction('customer-portal', { code });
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
    option('starter', 'Starter'),
    option('unlimited', 'Unlimited'),
    h('p', { class: 'muted small' }, 'Starter covers two areas. Unlimited covers any number. Your trial keeps running until the first charge.'),
    error);
}

/** Plain-language plan and trial status. */
function planText(sub) {
  if (!sub) return 'Checking your plan…';
  const names = { trial: 'Free trial', starter: 'Starter', unlimited: 'Unlimited' };
  if (sub.status === 'locked') return 'Your trial has ended. Counting is paused until a plan is active. Your data is kept.';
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

// MARK: - Owner account

function openOwner() {
  ui.owner.error = '';
  go('owner');
  loadOwnerData().then(refresh);
}

/** Loads the businesses the signed-in person owns (none if they're not signed in). */
async function loadOwnerData() {
  if (!currentUser()) {
    ui.owner.businesses = [];
    ui.owner.loaded = false;
    return;
  }
  try {
    ui.owner.businesses = (await ownerRpc('my_businesses', {})) ?? [];
    ui.owner.loaded = true;
  } catch (err) {
    ui.owner.error = friendlyOwnerError(err.message);
  }
}

function friendlyOwnerError(message) {
  if (/already_has_owner/.test(message)) return 'This business already has an owner. Ask the owner to add you.';
  if (/not_signed_in|Sign in first|sign-in has ended|expired/i.test(message)) return 'Your sign-in has ended. Send yourself a new link.';
  return message;
}

function ownerScreen() {
  const { store } = ctx;
  const user = currentUser();
  const done = h('button', {
    class: 'linkish',
    onclick: () => {
      if (readPending()) { clearPending(); ui.owner.intro = ''; go('name'); } else go('business');
    },
  }, 'Done');
  const errorText = ui.owner.error ? h('p', { class: 'error', role: 'alert' }, ui.owner.error) : null;

  if (!user) {
    const emailInput = h('input', {
      type: 'email', placeholder: 'you@example.com', autocomplete: 'email',
      inputmode: 'email', enterkeyhint: 'send', 'aria-label': 'Email address',
    });
    const send = async () => {
      const email = emailInput.value.trim();
      if (!email) return;
      busy(button, 'Sending…');
      try {
        await sendSignInLink(email);
        ui.owner.sent = email;
        ui.owner.error = '';
      } catch (err) {
        unbusy(button);
        ui.owner.error = err.message;
      }
      render();
    };
    const button = h('button', { class: 'btn primary big', onclick: send }, 'Send sign-in link');
    emailInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    ui.focus = 'input[aria-label="Email address"]';
    return screen(
      navBar('Owner account', null, done),
      ui.owner.intro ? h('p', { class: 'big-intro' }, ui.owner.intro) : null,
      h('p', { class: 'muted' }, 'The owner signs in to manage billing and the team. We email you a link, so there is no password.'),
      h('button', { class: 'btn big', onclick: () => { location.href = googleSignInUrl(); } }, 'Continue with Google'),
      h('p', { class: 'muted small center' }, 'or sign in with an email link, no password'),
      ui.owner.sent ? h('p', { class: 'card pad' }, `Check ${ui.owner.sent} for a sign-in link, and open it on this device.`) : null,
      h('label', { class: 'card form-card field' }, h('span', {}, 'Email'), emailInput),
      errorText,
      button,
    );
  }

  const thisOwned = ui.owner.businesses.some((b) => b.id === store.state.businessId);
  const claim = async () => {
    busy(claimButton, 'Claiming…');
    try {
      await ownerRpc('claim_business', { code: store.state.code });
      ui.owner.error = '';
      await loadOwnerData();
    } catch (err) {
      ui.owner.error = friendlyOwnerError(err.message);
    }
    render();
  };
  const claimButton = h('button', { class: 'btn primary big', onclick: claim }, 'Claim this business');
  const logout = async () => {
    await signOut();
    ui.owner = { businesses: [], sent: '', error: '', loaded: false };
    render();
  };

  return screen(
    navBar('Owner account', null, done),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Signed in'),
      h('p', {}, user.email),
      h('button', { class: 'btn', onclick: logout }, 'Sign out')),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Your businesses'),
      ui.owner.businesses.length
        ? h('ul', {}, ...ui.owner.businesses.map((b) => h('li', {}, b.name || '(no name)')))
        : h('p', { class: 'muted' }, 'None yet.')),
    thisOwned
      ? h('p', { class: 'card pad' }, `You own ${store.state.businessName || 'this business'}.`)
      : h('section', { class: 'card form-card' },
        h('h2', {}, 'This phone\'s business'),
        h('p', {}, `${store.state.businessName || 'This business'} doesn't have an owner signed in yet. Claim it to manage it.`),
        claimButton,
        h('p', { class: 'muted small' }, 'The first owner to claim a business keeps it.')),
    errorText,
  );
}

// MARK: - Business & code

function businessScreen() {
  const { store, engine } = ctx;
  const s = store.state;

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
      if (clean) store.setUserName(clean);
      e.target.value = store.state.userName;
    },
  });

  const last = s.lastSynced
    ? new Date(s.lastSynced).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    : 'Never';

  return screen(
    navBar('Business & Code', null, h('button', { class: 'linkish', onclick: () => go('count') }, 'Done')),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Business name'),
      nameInput,
      h('p', { class: 'muted small' }, 'Shown at the top of the screen on every device in your team.'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Your name'),
      userInput,
      h('p', { class: 'muted small' }, 'Saved with the counts you enter on this device, so your team can see who counted what.'),
    ),
    planSection(s.code, engine.subscription),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Invite link'),
      h('button', {
        class: 'btn', onclick: async (e) => {
          const ok = await copyText(inviteLink(s.code ?? ''));
          e.currentTarget.textContent = ok ? 'Copied' : 'Copy failed';
        },
      }, icon('copy', 18), ' Copy Invite Link'),
      h('p', { class: 'muted small' }, 'Opens the app, asks for a name and joins the team. Anyone with this link can join, so share it only with your team. Rotating the code stops old links working.'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Master code'),
      h('div', { class: 'code-big small' }, formatCode(s.code ?? '')),
      h('button', {
        class: 'btn', onclick: async (e) => {
          const ok = await copyText(formatCode(s.code ?? ''));
          e.currentTarget.textContent = ok ? 'Copied' : 'Copy failed';
        },
      }, icon('copy', 18), ' Copy Code'),
      h('p', { class: 'muted small' }, 'Share this code with your team. Anyone with it can see and change the counts, so keep it private.'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Sync'),
      h('p', {}, `Status: ${statusText()}`),
      h('p', { class: 'muted small' }, `Last synced: ${last}`),
      h('button', {
        class: 'btn', onclick: () => engine.syncNow(),
      }, 'Sync Now'),
    ),
    h('section', { class: 'card form-card' },
      h('h2', {}, 'Danger zone'),
      h('button', {
        class: 'btn danger', onclick: async () => {
          const ok = await confirmDialog({
            title: 'Rotate the code?',
            body: 'This phone gets a new code and the current one stops working. Every other phone will show "Invalid business code" until the new code is entered on it. All beers and counts are kept.',
            action: 'Rotate Code', danger: true,
          });
          if (!ok) return;
          try {
            const code = await engine.rotateCode();
            ui.createdCode = code;
            ui.createdMode = 'rotated';
            go('created');
          } catch (err) {
            setError(messageFor(err));
          }
        },
      }, icon('copy', 18), ' Rotate Code'),
      h('p', { class: 'muted small' }, 'Rotate if the code may have been shared with someone who shouldn\'t have it.'),
      h('button', {
        class: 'btn danger', onclick: async () => {
          const ok = await confirmDialog({
            title: `Remove this device from ${s.businessName || 'this business'}?`,
            body: 'This device stops syncing and forgets the team code. Nothing is deleted for the rest of your team. Any counts on this device that haven\'t synced yet won\'t be sent.',
            action: 'Remove Device', danger: true,
          });
          if (!ok) return;
          engine.leaveBusiness();
          go('home');
        },
      }, 'Remove This Device'),
      h('p', { class: 'muted small' }, 'Use this on a phone or computer that\'s being handed on, or shouldn\'t see your counts any more. To join again, enter the team code.'),
      h('button', {
        class: 'btn danger', onclick: async () => {
          const ok = await confirmDialog({
            title: 'Delete this business?',
            body: 'All beers and counts will be permanently deleted from the server and this phone, for everyone using this business. This can\'t be undone. Export a report first if you need one.',
            action: 'Delete Forever', danger: true, typeToConfirm: 'DELETE',
          });
          if (!ok) return;
          try {
            await engine.deleteBusiness();
            go('home');
          } catch (err) {
            setError(messageFor(err));
          }
        },
      }, 'Delete Business'),
      h('p', { class: 'muted small' }, 'Permanently deletes this business, its beer list and all counts from the server and from this device. Other devices lose access.'),
    ),
    errorLine(),
  );
}
