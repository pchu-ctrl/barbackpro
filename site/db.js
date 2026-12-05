// A small IndexedDB wrapper. Counts and beers each have their own store so one tap
// writes one record, not the whole file. "kv" holds the sync state and the outbox.
const NAME = 'beercount';
const VERSION = 1;
const STORES = ['counts', 'beers', 'kv'];
let opening = null;

function open() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        for (const s of STORES) {
          if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return opening;
}

function transaction(store, mode, work) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const result = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

export function get(store, key) {
  return transaction(store, 'readonly', (s) => s.get(key));
}

export function put(store, key, value) {
  return transaction(store, 'readwrite', (s) => s.put(value, key));
}

export function del(store, key) {
  return transaction(store, 'readwrite', (s) => s.delete(key));
}

export function clear(store) {
  return transaction(store, 'readwrite', (s) => s.clear());
}

/** Writes many [key, value] pairs in one transaction. */
export async function putMany(store, pairs) {
  if (!pairs.length) return;
  const db = await open();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const s = tx.objectStore(store);
    for (const [key, value] of pairs) s.put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Every [key, value] pair in a store. */
export async function entries(store) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const out = [];
    const tx = db.transaction(store, 'readonly');
    const req = tx.objectStore(store).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        out.push([cursor.key, cursor.value]);
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

/** Asks the browser not to evict this site's data when the phone is low on space. */
export async function requestPersistence() {
  try {
    return (await navigator.storage?.persist?.()) === true;
  } catch {
    return false;
  }
}
