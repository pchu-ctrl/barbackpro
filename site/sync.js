// Keeps this phone's LocalStore in step with the shared sheet.
// - Every local edit is queued in the outbox (saved on disk), so nothing is lost offline.
// - A sync uploads the outbox, then downloads what changed and merges it.
// - It runs ~2 s after editing stops, every 60 s while the page is open, when the page
//   becomes visible, and when the connection comes back.
import { api, SyncError } from './api.js';
import { generateCode, normalizeCode, isWellFormed } from './codes.js';
import { toRemoteCount, toRemoteBeer, toRemoteArea } from './store.js';
import { cleanText, parseTs } from './model.js';
import { MAX_BUSINESS_NAME } from './config.js';

export const STATUS = {
  SYNCED: 'synced',
  SYNCING: 'syncing',
  OFFLINE: 'offline',
  INVALID: 'invalidCode',
  ERROR: 'error',
  LOCKED: 'locked',
};

export class MembershipError extends Error {}

export class SyncEngine {
  constructor(store) {
    this.store = store;
    this.status = STATUS.SYNCED;
    this.error = null;
    this.subscription = null;   // { plan, status, trial_ends_at, current_period_end }
    this.listeners = new Set();
    this.running = false;
    this.rerun = false;
    this.pushTimer = null;
    this.pollTimer = null;
    this.pushDelay = 2000;
    this.pollInterval = 60000;
    store.onLocalEdit = () => this.schedulePush();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn();
  }

  setStatus(status, error = null) {
    this.status = status;
    this.error = error;
    this.emit();
  }

  get state() {
    return this.store.state;
  }

  get isMember() {
    return !!this.state.code && !!this.state.businessId;
  }

  // MARK: Joining, setting up, rotating

  /** Creates the business on the server and uploads everything on this phone. Returns the code. */
  async setUpNewBusiness(name) {
    const code = generateCode();
    const id = await api.createBusiness(code);
    const clean = cleanText(name, MAX_BUSINESS_NAME);
    const s = this.state;
    s.code = code;
    s.businessId = id;
    s.cursor = null;
    s.businessName = clean || null;
    s.nameEditedAt = Date.now();
    s.namePending = !!clean;
    // Start from scratch: beers and counts already on this phone are cleared, not uploaded.
    await this.store.eraseAll();
    this.store.addDefaultAreas();
    this.setStatus(STATUS.SYNCED);
    await this.syncNow();
    return code;
  }

  /** Checks the code, then replaces this phone's data with the business's. */
  async join(raw) {
    if (!isWellFormed(raw)) throw new MembershipError('That doesn\'t look like a master code. It has 26 letters and numbers.');
    const code = normalizeCode(raw);
    const id = await api.verify(code);
    const pull = await api.pull(code, null);

    await this.store.replaceAll(pull);
    const s = this.state;
    s.code = code;
    s.businessId = id;
    s.businessName = null;
    s.nameEditedAt = null;
    s.namePending = false;
    this.store.applyRemoteBusiness(pull.business);
    s.cursor = parseTs(pull.server_time) - 60000;
    s.lastSynced = Date.now();
    s.pendingCode = null;
    this.store.saveMeta();
    this.setStatus(STATUS.SYNCED);
  }

  /** Replaces the master code. Data is kept; other phones must enter the new code. */
  async rotateCode() {
    if (!this.isMember) throw new MembershipError('This phone isn\'t connected to a business.');
    const old = this.state.code;
    const next = generateCode();
    this.state.pendingCode = next;
    this.store.saveMeta();
    try {
      await api.rotate(old, next);
    } catch (err) {
      // If the server did rotate but the reply was lost, the new code already works.
      const ok = await api.verify(next).then((id) => id === this.state.businessId).catch(() => false);
      if (!ok) throw err;
    }
    this.state.code = next;
    this.state.pendingCode = null;
    this.store.saveMeta();
    if (this.status === STATUS.INVALID) this.setStatus(STATUS.SYNCED);
    return next;
  }

  /** After "Invalid business code": accepts the rotated code for the same business. */
  async enterNewCode(raw) {
    if (!isWellFormed(raw)) throw new MembershipError('That doesn\'t look like a master code. It has 26 letters and numbers.');
    const code = normalizeCode(raw);
    const id = await api.verify(code);
    if (id !== this.state.businessId) throw new MembershipError('That code belongs to a different business.');
    this.state.code = code;
    this.store.saveMeta();
    this.setStatus(STATUS.SYNCED);
    await this.syncNow();
  }

  /** Permanently deletes the business from the server and erases this phone's copy. */
  async deleteBusiness() {
    if (!this.isMember) throw new MembershipError('This phone isn\'t connected to a business.');
    await api.deleteBusiness(this.state.code);
    await this.store.eraseAll();
    this.leaveBusiness();
  }

  /** Disconnects this phone. Local data stays; the next screen is set up or join. */
  leaveBusiness() {
    const s = this.state;
    s.code = null;
    s.businessId = null;
    s.pendingCode = null;
    s.businessName = null;
    s.nameEditedAt = null;
    s.namePending = false;
    s.cursor = null;
    s.lastSynced = null;
    this.store.outbox = { counts: new Set(), beers: new Set(), areas: new Set() };
    clearTimeout(this.pushTimer);
    this.store.saveMeta();
    this.setStatus(STATUS.SYNCED);
  }

  /** Renames the business on this phone right away; uploads with the next sync. */
  setBusinessName(raw) {
    const clean = cleanText(raw, MAX_BUSINESS_NAME);
    if (!clean) return false;
    if (clean === this.state.businessName) return true;
    const s = this.state;
    s.businessName = clean;
    s.nameEditedAt = Date.now();
    s.namePending = true;
    this.store.saveMeta();
    this.store.emit();
    this.schedulePush();
    return true;
  }

  // MARK: Syncing

  schedulePush() {
    if (!this.isMember) return;
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.syncNow(), this.pushDelay);
  }

  /** Upload the outbox, then download and merge. Overlapping calls fold into one extra pass. */
  async syncNow() {
    if (!this.isMember || this.status === STATUS.INVALID) return;
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = true;
    try {
      do {
        this.rerun = false;
        this.setStatus(STATUS.SYNCING);
        try {
          await this.push();
          await this.pull();
          this.state.lastSynced = Date.now();
          this.store.saveMeta();
          await this.refreshSubscription();
          this.setStatus(STATUS.SYNCED);
        } catch (err) {
          if (err instanceof SyncError && err.kind === 'invalidCode') {
            if (await this.recoverPendingRotation()) {
              this.rerun = true;
              continue;
            }
            this.setStatus(STATUS.INVALID);
            return;
          }
          if (err instanceof SyncError && err.kind === 'offline') {
            this.setStatus(STATUS.OFFLINE);
            return;
          }
          if (/subscription_locked/.test(err.message)) {
            this.setStatus(STATUS.LOCKED);
            return;
          }
          this.setStatus(STATUS.ERROR, err.message);
          return;
        }
      } while (this.rerun);
    } finally {
      this.running = false;
    }
  }

  async push() {
    const s = this.state;
    const code = s.code;
    const store = this.store;

    // Areas first, so a new area exists before counts for it arrive.
    const areaItems = [];
    for (const id of [...store.outbox.areas]) {
      const a = store.areas.get(id);
      if (a) areaItems.push(a);
      else store.outbox.areas.delete(id);
    }
    if (areaItems.length) {
      await api.pushAreas(code, areaItems.map(toRemoteArea));
      for (const a of areaItems) {
        if (store.areas.get(a.id) === a) store.outbox.areas.delete(a.id);
      }
      store.saveMeta();
    }

    if (s.namePending && s.businessName) {
      const sent = s.nameEditedAt;
      await api.setBusinessName(code, s.businessName, sent);
      if (s.nameEditedAt === sent) s.namePending = false;   // not renamed again meanwhile
      store.saveMeta();
    }

    // Beers first, so a new beer and its counts arrive together.
    const beerIds = [...store.outbox.beers];
    const beers = [];
    for (const id of beerIds) {
      const b = store.brands.get(id);
      if (b) beers.push(b);
      else store.outbox.beers.delete(id);
    }
    if (beers.length) {
      await api.pushBeers(code, beers.map(toRemoteBeer));
      for (const b of beers) {
        if (store.brands.get(b.id) === b) store.outbox.beers.delete(b.id);   // unchanged since sent
      }
      store.saveMeta();
    }

    const items = [];
    for (const key of [...store.outbox.counts]) {
      const entry = store.counts.get(key);
      const remote = entry && toRemoteCount(key, entry);
      if (remote) items.push({ key, entry, remote });
      else store.outbox.counts.delete(key);
    }
    for (let start = 0; start < items.length; start += 1000) {
      const chunk = items.slice(start, start + 1000);
      await api.pushCounts(code, chunk.map((x) => x.remote));
      for (const x of chunk) {
        if (store.counts.get(x.key) === x.entry) store.outbox.counts.delete(x.key);
      }
      store.saveMeta();
    }
  }

  async pull() {
    const s = this.state;
    const result = await api.pull(s.code, s.cursor);
    this.store.applyRemote(result);
    this.store.applyRemoteBusiness(result.business);
    // Overlap a minute so a write that committed just behind the cursor isn't missed.
    s.cursor = parseTs(result.server_time) - 60000;
    this.store.saveMeta();
  }

  /** The plan and trial status for this business. Not essential: a failure leaves the last one. */
  async refreshSubscription() {
    if (!this.isMember) return;
    try {
      this.subscription = await api.getSubscription(this.state.code);
    } catch {
      // Keep the last known status.
    }
  }

  /** A rotation whose reply was lost: if the saved new code works, use it. */
  async recoverPendingRotation() {
    const pending = this.state.pendingCode;
    if (!pending) return false;
    try {
      const id = await api.verify(pending);
      if (id !== this.state.businessId) return false;
      this.state.code = pending;
      this.state.pendingCode = null;
      this.store.saveMeta();
      return true;
    } catch {
      return false;
    }
  }

  // MARK: Page lifecycle

  start() {
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this.syncNow(), this.pollInterval);
    window.addEventListener('online', () => {
      if (this.isMember) this.syncNow();
    });
    window.addEventListener('offline', () => {
      if (this.isMember && this.status !== STATUS.SYNCING) this.setStatus(STATUS.OFFLINE);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.syncNow();
    });
  }
}

