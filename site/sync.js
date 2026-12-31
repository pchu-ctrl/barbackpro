// Keeps this phone's LocalStore in step with the shared sheet.
// - Every local edit is queued in the outbox (saved on disk), so nothing is lost offline.
// - A sync uploads the outbox, then downloads what changed and merges it.
// - It runs ~2 s after editing stops, every 60 s while the page is open, when the page
//   becomes visible, and when the connection comes back.
import { api, SyncError } from './api.js';
import { currentUser, SignedOutError } from './auth.js';
import { toRemoteCount, toRemoteBeer, toRemoteArea, normalizeParDefaults, normalizeSalesUnits } from './store.js';
import { cleanText, parseTs, normalizeSection } from './model.js';
import { MAX_BUSINESS_NAME } from './config.js';

export const STATUS = {
  SYNCED: 'synced',
  SYNCING: 'syncing',
  OFFLINE: 'offline',
  SIGNED_OUT: 'signedOut',   // this device's business is here, but nobody is signed in
  NO_ACCESS: 'noAccess',     // signed in, but not a member (an old code device waiting for an invite)
  ERROR: 'error',
  LOCKED: 'locked',
};

export class MembershipError extends Error {}

export class SyncEngine {
  constructor(store) {
    this.store = store;
    this.status = STATUS.SYNCED;
    this.error = null;
    this.subscription = null;   // { plan, status, trial_ends_at, current_period_end, billing }
    this.notice = null;         // shown once on the welcome screen, e.g. after being removed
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

  /** This device has a business (it may still need someone to sign in). */
  get isMember() {
    return !!this.state.businessId;
  }

  get isOwner() {
    return this.state.role === 'owner';
  }

  /** A device set up before sign-in: it still holds the old master code. */
  get isLegacy() {
    return !!this.state.code;
  }

  // MARK: Creating, opening, leaving

  /** Creates a business owned by the signed-in person, starting from an empty list. */
  async createBusiness(name) {
    const clean = cleanText(name, MAX_BUSINESS_NAME);
    const res = await api.createBusiness(clean, this.state.userName);
    await this.store.eraseAll();
    const s = this.state;
    Object.assign(s, {
      code: null, pendingCode: null, businessId: res.id, role: 'owner', cursor: null, lastSynced: null,
      businessName: res.name ?? clean, nameEditedAt: Date.now(), namePending: false, myNamePending: false,
    });
    this.store.addDefaultAreas();
    this.store.saveMeta();
    this.setStatus(STATUS.SYNCED);
    await this.syncNow();
  }

  /**
   * Opens a business the signed-in person belongs to: { id, name, role }.
   * The same business that's already on this device keeps its unsent counts and sends them now.
   * A different one replaces what's on this device.
   */
  async openBusiness(biz) {
    const s = this.state;
    if (biz.id === s.businessId) {
      Object.assign(s, { code: null, pendingCode: null, role: biz.role });
      this.store.saveMeta();
      this.setStatus(STATUS.SYNCED);
      await this.syncNow();
      return;
    }
    const pull = await api.pull(biz.id, null);
    await this.store.replaceAll(pull);
    Object.assign(s, {
      code: null, pendingCode: null, businessId: biz.id, role: pull.me?.role ?? biz.role,
      businessName: null, nameEditedAt: null, namePending: false, myNamePending: false,
    });
    this.store.applyRemoteBusiness(pull.business);
    this.applyMe(pull.me);
    s.cursor = parseTs(pull.server_time) - 60000;
    s.lastSynced = Date.now();
    this.store.saveMeta();
    this.setStatus(STATUS.SYNCED);
    this.refreshSubscription().then(() => this.emit());
  }

  /** Joins the business an invite link is for, then opens it. Returns its { id, name, role }. */
  async acceptInvite(token) {
    const biz = await api.acceptInvite(token, this.state.userName);
    await this.openBusiness(biz);
    return biz;
  }

  /**
   * An old code device, now signed in: if nobody owns the business yet, this person becomes the owner.
   * Returns 'owner', or 'needsInvite' when someone else already owns it.
   */
  async claimLegacy() {
    try {
      const biz = await api.claimWithCode(this.state.code, this.state.userName);
      await this.openBusiness(biz);
      return 'owner';
    } catch (err) {
      if (err instanceof SyncError && err.kind === 'server' && /already_has_owner|invalid_code/.test(err.message)) {
        this.setStatus(STATUS.NO_ACCESS);
        return 'needsInvite';
      }
      throw err;
    }
  }

  /** Permanently deletes the business (owner only) and erases this device's copy. */
  async deleteBusiness() {
    if (!this.isMember) throw new MembershipError('This device isn\'t connected to a business.');
    await api.deleteBusiness(this.state.businessId);
    await this.forgetBusiness();
  }

  /** Staff: leaves the team for good, and erases this device's copy. */
  async leaveTeam() {
    await api.leave(this.state.businessId);
    await this.forgetBusiness();
  }

  /** Erases this device's copy of the business. The business itself is untouched. */
  async forgetBusiness() {
    const s = this.state;
    Object.assign(s, {
      code: null, pendingCode: null, businessId: null, role: null, businessName: null, nameEditedAt: null,
      namePending: false, myNamePending: false, cursor: null, lastSynced: null,
    });
    clearTimeout(this.pushTimer);
    this.subscription = null;
    await this.store.eraseAll();
    this.setStatus(STATUS.SYNCED);
  }

  /** Saves the person's name here and on the server (with the next sync). */
  setMyName(name) {
    this.store.setUserName(name);
    if (!this.isMember) return;
    this.state.myNamePending = true;
    this.store.saveMeta();
    this.schedulePush();
  }

  /** Takes the name and role the server has for this person. */
  applyMe(me) {
    if (!me) return;
    const s = this.state;
    if (me.role) s.role = me.role;
    if (me.name && !s.myNamePending && me.name !== s.userName) this.store.setUserName(me.name);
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

  /** Sends a short record of a failure to the team's error log. Never throws, and never blocks sync. */
  reportError(context, err) {
    try {
      const bid = this.state.businessId;
      if (!bid) return;
      const agent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
      api.logError(bid, context, String(err?.message ?? err), agent).catch(() => {});
    } catch {
      // Logging is best effort.
    }
  }

  /**
   * Reports crashes that nothing else handled, so they reach the error log instead of only this
   * phone's console. The same message is sent once per page load, and at most 10 in total.
   * Being offline, signed out or cancelled is normal, not a fault, so those are left out.
   */
  watchForCrashes(target = window) {
    const seen = new Set();
    const report = (err) => {
      if (!err || !this.state.businessId) return;
      if (err instanceof SyncError && err.kind !== 'server') return;
      if (err instanceof SignedOutError || err.name === 'AbortError') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const message = String(err.message ?? err);
      if (seen.has(message) || seen.size >= 10) return;
      seen.add(message);
      this.reportError('crash', err);
    };
    // No error object means a script from outside the app (a browser extension), not a fault here.
    target.addEventListener('error', (e) => report(e.error));
    target.addEventListener('unhandledrejection', (e) => report(e.reason));
  }

  /** Sets a section's default par (null clears it). Shared with the team on the next sync. */
  setParDefault(section, value) {
    const sec = normalizeSection(section);
    const n = value == null || value === '' ? null : Math.max(0, Math.round(Number(value)));
    if (n !== null && !Number.isFinite(n)) return;
    const s = this.state;
    s.parDefaults = { ...normalizeParDefaults(s.parDefaults), [sec]: n };
    s.parDefaultsEditedAt = Date.now();
    s.parDefaultsPending = true;
    this.store.saveMeta();
    this.store.emit();
    this.schedulePush();
  }

  /** Replaces the business's sales units for wine and liquor. Shared with the team on the next sync. */
  setSalesUnits(units) {
    const s = this.state;
    s.salesUnits = normalizeSalesUnits(units);
    s.salesUnitsEditedAt = Date.now();
    s.salesUnitsPending = true;
    this.store.saveMeta();
    this.store.emit();
    this.schedulePush();
  }

  // MARK: Syncing

  schedulePush() {
    if (!this.isMember) return;
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.syncNow(), this.pushDelay);
  }

  /** Upload the outbox, then download and merge. Overlapping calls fold into one extra pass. */
  async syncNow() {
    if (!this.isMember) return;
    if (!currentUser()) {
      if (this.status !== STATUS.SIGNED_OUT) this.setStatus(STATUS.SIGNED_OUT);
      return;
    }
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
          if (this.isLegacy && await this.claimLegacy() !== 'owner') return;
          await this.push();
          await this.pull();
          this.state.lastSynced = Date.now();
          this.store.saveMeta();
          await this.refreshSubscription();
          this.setStatus(STATUS.SYNCED);
        } catch (err) {
          if (err instanceof SyncError && err.kind === 'signedOut') {
            this.setStatus(STATUS.SIGNED_OUT);
            return;
          }
          if (err instanceof SyncError && err.kind === 'noAccess') {
            // Removed from the team, or the business was deleted: this device's copy goes too.
            const name = this.state.businessName;
            await this.forgetBusiness();
            this.notice = `${name || 'That business'} isn't available to this account any more. Someone may have removed you or deleted it. Sign out and back in to see your businesses, or ask the owner for a new invite link.`;
            this.emit();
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
          this.reportError('sync', err);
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
    const bid = s.businessId;
    const store = this.store;

    if (s.myNamePending && s.userName) {
      const sent = s.userName;
      await api.setMyName(bid, sent);
      if (s.userName === sent) s.myNamePending = false;
      store.saveMeta();
    }

    // Areas first, so a new area exists before counts for it arrive.
    const areaItems = [];
    for (const id of [...store.outbox.areas]) {
      const a = store.areas.get(id);
      if (a) areaItems.push(a);
      else store.outbox.areas.delete(id);
    }
    if (areaItems.length) {
      await api.pushAreas(bid, areaItems.map(toRemoteArea));
      for (const a of areaItems) {
        if (store.areas.get(a.id) === a) store.outbox.areas.delete(a.id);
      }
      store.saveMeta();
    }

    if (s.namePending && s.businessName && s.role === 'owner') {
      const sent = s.nameEditedAt;
      await api.setBusinessName(bid, s.businessName, sent);
      if (s.nameEditedAt === sent) s.namePending = false;   // not renamed again meanwhile
      store.saveMeta();
    }

    // Defaults are optional: if the server can't take them yet, keep them pending and carry on with products and counts.
    if (s.parDefaultsPending && s.role === 'owner') {
      const sent = s.parDefaultsEditedAt;
      const defaults = { ...s.parDefaults };
      try {
        await api.setParDefaults(bid, defaults, sent);
        if (s.parDefaultsEditedAt === sent) s.parDefaultsPending = false;   // not changed again meanwhile
      } catch (err) {
        console.warn('Default par not saved yet:', err.message);
        this.reportError('default_par', err);
      }
      store.saveMeta();
    }

    if (s.salesUnitsPending && s.role === 'owner') {
      const sent = s.salesUnitsEditedAt;
      try {
        await api.setSalesUnits(bid, normalizeSalesUnits(s.salesUnits), sent);
        if (s.salesUnitsEditedAt === sent) s.salesUnitsPending = false;   // not changed again meanwhile
      } catch (err) {
        console.warn('Sales units not saved yet:', err.message);
        this.reportError('sales_units', err);
      }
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
      await api.pushBeers(bid, beers.map(toRemoteBeer));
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
      await api.pushCounts(bid, chunk.map((x) => x.remote));
      for (const x of chunk) {
        if (store.counts.get(x.key) === x.entry) store.outbox.counts.delete(x.key);
      }
      store.saveMeta();
    }
  }

  async pull() {
    const s = this.state;
    const result = await api.pull(s.businessId, s.cursor);
    this.store.applyRemote(result);
    this.store.applyRemoteBusiness(result.business);
    this.applyMe(result.me);
    // Overlap a minute so a write that committed just behind the cursor isn't missed.
    s.cursor = parseTs(result.server_time) - 60000;
    this.store.saveMeta();
  }

  /**
   * Brings this device fully up to date for the full export: every product, area and count the
   * server has, merged with anything here that hasn't uploaded yet. It only reads from the server,
   * so it also works when counting is paused because a trial or plan ended.
   */
  async pullEverything() {
    if (!this.isMember) throw new MembershipError('This device isn\'t connected to a business.');
    const bid = this.state.businessId;
    const result = await api.pullEverything(bid);
    if (this.state.businessId !== bid) throw new MembershipError('The business on this device changed. Try again.');
    this.store.applyRemote(result);
    this.store.applyRemoteBusiness(result.business);
    this.store.saveMeta();
  }

  /** The plan and trial status for this business. Not essential: a failure leaves the last one. */
  async refreshSubscription() {
    if (!this.isMember) return;
    try {
      this.subscription = await api.getSubscription(this.state.businessId);
    } catch {
      // Keep the last known status.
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

