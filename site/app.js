// Starts the app: loads this device's saved copy and sign-in, starts syncing, and registers the offline cache.
import { LocalStore } from './store.js';
import { SyncEngine } from './sync.js';
import { requestPersistence } from './db.js';
import { init } from './ui.js';
import { loadSession } from './auth.js';

const SPLASH_MIN_MS = 1500;
const startedAt = performance.now();

/** Holds the splash until at least SPLASH_MIN_MS have passed since the page started. */
async function waitForSplash() {
  const left = SPLASH_MIN_MS - (performance.now() - startedAt);
  if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
}

function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash || splash.classList.contains('done')) return;
  splash.classList.add('done');
  setTimeout(() => splash.remove(), 400);
}

async function start() {
  const store = new LocalStore();
  try {
    await store.load();
  } catch (err) {
    await waitForSplash();
    hideSplash();
    document.getElementById('app').replaceChildren(
      Object.assign(document.createElement('main'), { className: 'screen' }),
    );
    document.getElementById('app').firstChild.textContent =
      'This browser can\'t save data on this phone, so BarBack Pro can\'t start. Try Chrome or Safari, and turn off private browsing.';
    console.error(err);
    return;
  }

  await loadSession(); // Before anything syncs: every request carries the signed-in person's token.
  const engine = new SyncEngine(store);
  engine.watchForCrashes();
  try {
    await init({ store, engine });
  } finally {
    await waitForSplash();
    hideSplash();
  }
  engine.start();
  requestPersistence();
  if (engine.isMember) engine.syncNow();

  if ('serviceWorker' in navigator) watchForUpdates();
}

/**
 * Keeps phones on the newest version. A home-screen app is usually resumed rather than reopened,
 * so it checks for a new version each time it comes back to the front, and reloads once the new
 * version has taken over. Counts are saved as they're typed, so the reload loses nothing.
 */
function watchForUpdates() {
  const sw = navigator.serviceWorker;
  const hadController = Boolean(sw.controller); // The very first install shouldn't reload the page.
  let reloading = false;
  sw.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    reloading = true;
    const reload = () => location.reload();
    // Don't pull the page out from under someone typing a count; wait until they leave the box.
    const active = document.activeElement;
    if (active && active.matches('input, textarea')) active.addEventListener('blur', reload, { once: true });
    else reload();
  });
  sw.register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      const check = () => reg.update().catch(() => { /* offline: try again next time */ });
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
      setInterval(check, 30 * 60 * 1000);
    })
    .catch((err) => console.error('Offline cache not available', err));
}

// Never leave the splash up for good, even if something above fails.
setTimeout(hideSplash, 8000);
start();
