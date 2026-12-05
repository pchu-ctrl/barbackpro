// Starts the app: loads this phone's saved copy, starts syncing, and registers the offline cache.
import { LocalStore } from './store.js';
import { SyncEngine } from './sync.js';
import { requestPersistence } from './db.js';
import { init } from './ui.js';

async function start() {
  const store = new LocalStore();
  try {
    await store.load();
  } catch (err) {
    document.getElementById('app').replaceChildren(
      Object.assign(document.createElement('main'), { className: 'screen' }),
    );
    document.getElementById('app').firstChild.textContent =
      'This browser can\'t save data on this phone, so Bar Back Pro can\'t start. Try Chrome or Safari, and turn off private browsing.';
    console.error(err);
    return;
  }

  const engine = new SyncEngine(store);
  init({ store, engine });
  engine.start();
  requestPersistence();
  if (engine.isMember) engine.syncNow();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.error('Offline cache not available', err));
  }
}

start();
