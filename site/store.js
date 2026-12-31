// This phone's copy of the business: beers, counts, sync state and the outbox of
// changes waiting to upload. The screen always reads from here, so counting works offline.
import * as db from './db.js';
import { countKey, parseCountKey, isAreaId, emptyTally, tallyIsEmpty, AREAS, iso, parseTs, cleanText, SECTION_ORDER, normalizeSection, DEFAULT_AREAS,
  cleanPours, poursEqual, cleanUnitList, DEFAULT_SALES_UNITS, POUR_SECTIONS, BOTTLE_SIZES } from './model.js';
import { MAX_BUSINESS_NAME, MAX_PERSON_NAME } from './config.js';

const TALLY_FIELDS = ['cases', 'sixPacks', 'singles', 'tenths'];

/** Last-write-wins: later edit time wins; equal times are broken by device id, like the server. */
export function isNewer(a, b) {
  return a.editedAt > b.editedAt || (a.editedAt === b.editedAt && a.deviceId > b.deviceId);
}

const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function brandFromRemote(r) {
  return {
    id: r.beer_id,
    name: r.name,
    sortOrder: Number(r.sort_order) || 0,
    deleted: !!r.deleted,
    editedAt: parseTs(r.edited_at) ?? 0,
    deviceId: r.device_id ?? '',
    section: normalizeSection(r.section),
    par: r.par == null ? null : Number(r.par),
    bottleMl: r.bottle_ml == null ? null : Number(r.bottle_ml),
  };
}

export function entryFromRemote(c) {
  return {
    cases: c.cases ?? 0,
    sixPacks: c.six_packs ?? 0,
    singles: c.singles ?? 0,
    tenths: c.tenths ?? 0,
    pours: cleanPours(c.pours),
    editedAt: parseTs(c.edited_at) ?? 0,
    deviceId: c.device_id ?? '',
    editedBy: c.edited_by || undefined,
  };
}

export function areaFromRemote(r) {
  return {
    id: r.area_id,
    name: cleanText(r.name ?? '', 40) || 'Area',
    sortOrder: Number(r.sort_order) || 0,
    deleted: !!r.deleted,
    editedAt: parseTs(r.edited_at) ?? 0,
    deviceId: r.device_id ?? '',
  };
}

export function toRemoteArea(a) {
  return {
    area_id: a.id,
    name: a.name,
    sort_order: a.sortOrder,
    deleted: a.deleted,
    edited_at: iso(a.editedAt),
    device_id: a.deviceId,
  };
}

export function toRemoteBeer(b) {
  return {
    beer_id: b.id,
    name: b.name,
    sort_order: b.sortOrder,
    deleted: b.deleted,
    edited_at: iso(b.editedAt),
    device_id: b.deviceId,
    section: normalizeSection(b.section),
    par: b.par ?? null,
    bottle_ml: b.bottleMl ?? null,
  };
}

export function toRemoteCount(key, e) {
  const p = parseCountKey(key);
  if (!p) return null;
  const out = {
    date: p.date,
    session: p.session,
    tab: p.area,
    beer_id: p.beerId,
    cases: e.cases,
    six_packs: e.sixPacks,
    singles: e.singles,
    tenths: e.tenths ?? 0,
    pours: e.pours ?? {},
    edited_at: iso(e.editedAt),
    device_id: e.deviceId,
  };
  if (e.editedBy) out.edited_by = e.editedBy;
  return out;
}

export class LocalStore {
  constructor() {
    this.counts = new Map();   // countKey -> entry
    this.brands = new Map();   // beer id -> beer (deleted ones kept, hidden)
    this.areas = new Map();    // area id -> area (deleted ones kept, hidden)
    this.outbox = { counts: new Set(), beers: new Set(), areas: new Set() };
    this.state = {
      deviceId: null,
      code: null,            // only on devices set up before sign-in: the old master code, until claimed
      businessId: null,
      role: null,            // 'owner' | 'staff' in this business
      pendingCode: null,     // no longer used
      cursor: null,          // last pull time (ms)
      lastSynced: null,
      businessName: null,
      nameEditedAt: null,
      namePending: false,
      parDefaults: { beer: null, wine: null, liquor: null },  // default par per section, shared with the team
      parDefaultsEditedAt: null,
      parDefaultsPending: false,
      salesUnits: null,      // { wine: [...], liquor: [...] } once the owner edits them; null = built-in defaults
      salesUnitsEditedAt: null,
      salesUnitsPending: false,
      userName: '',
      myNamePending: false,  // the person's name still has to reach the server
    };
    this.listeners = new Set();
    this.onLocalEdit = null;  // set by the engine to schedule an upload
    this.onError = null;
  }

  // MARK: Loading and saving

  async load() {
    const [countRows, beerRows, meta] = await Promise.all([
      db.entries('counts'),
      db.entries('beers'),
      db.get('kv', 'meta'),
    ]);
    for (const [k, v] of countRows) this.counts.set(k, v);
    for (const [k, v] of beerRows) this.brands.set(k, { ...v, section: normalizeSection(v.section) });
    if (meta) {
      Object.assign(this.state, meta.state);
      this.outbox = {
        counts: new Set(meta.outbox.counts),
        beers: new Set(meta.outbox.beers),
        areas: new Set(meta.outbox.areas ?? []),
      };
      for (const a of meta.areas ?? []) this.areas.set(a.id, a);
    }
    if (!this.state.deviceId) {
      this.state.deviceId = crypto.randomUUID();
      this.saveMeta();
    }
  }

  saveMeta() {
    db.put('kv', 'meta', {
      state: { ...this.state },
      areas: [...this.areas.values()],
      outbox: { counts: [...this.outbox.counts], beers: [...this.outbox.beers], areas: [...this.outbox.areas] },
    }).catch((err) => this.onError?.(err));
  }

  persist(countKeys = [], beerIds = []) {
    const countPairs = countKeys.filter((k) => this.counts.has(k)).map((k) => [k, this.counts.get(k)]);
    const beerPairs = beerIds.filter((id) => this.brands.has(id)).map((id) => [id, this.brands.get(id)]);
    Promise.all([db.putMany('counts', countPairs), db.putMany('beers', beerPairs)])
      .catch((err) => this.onError?.(err));
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn();
  }

  // MARK: Reading

  /** Beers on the count screen, in order. */
  get brandList() {
    return [...this.brands.values()]
      .filter((b) => !b.deleted)
      .sort((a, b) =>
        SECTION_ORDER.indexOf(normalizeSection(a.section)) - SECTION_ORDER.indexOf(normalizeSection(b.section))
        || a.sortOrder - b.sortOrder || byName(a.name, b.name));
  }

  tally(day, session, area, beerId) {
    const e = this.counts.get(countKey(day, session, area, beerId));
    return e ? { cases: e.cases, sixPacks: e.sixPacks, singles: e.singles, tenths: e.tenths ?? 0, pours: { ...(e.pours ?? {}) } } : emptyTally();
  }

  /** Everything on this phone, for uploading when a new business is set up. */
  get everythingKeys() {
    return { counts: [...this.counts.keys()], beers: [...this.brands.keys()] };
  }

  get pendingCount() {
    return this.outbox.counts.size + this.outbox.beers.size + (this.state.namePending ? 1 : 0);
  }

  // MARK: Local edits (each one queues an upload)

  setTally(day, session, area, beerId, t) {
    const key = countKey(day, session, area, beerId);
    const cur = this.counts.get(key);
    if (cur && TALLY_FIELDS.every((f) => (cur[f] ?? 0) === (t[f] ?? 0)) && poursEqual(cur.pours, t.pours)) return false;
    if (!cur && tallyIsEmpty(t)) return false;
    this.counts.set(key, {
      cases: t.cases,
      sixPacks: t.sixPacks,
      singles: t.singles,
      tenths: t.tenths ?? 0,
      pours: cleanPours(t.pours),
      editedAt: Date.now(),
      deviceId: this.state.deviceId,
      editedBy: this.state.userName || undefined,
    });
    this.outbox.counts.add(key);
    this.localEdited({ countKeys: [key] });
    return true;
  }

  adjust(day, session, area, beerId, unit, delta) {
    const t = this.tally(day, session, area, beerId);
    t[unit] = Math.max(0, (t[unit] ?? 0) + delta);
    return this.setTally(day, session, area, beerId, t);
  }

  /** Sets how many of a sales unit sold. The unit's size is saved with it, so later size changes don't rewrite it. */
  setPour(day, session, area, beerId, unit, n) {
    const t = this.tally(day, session, area, beerId);
    const count = Math.max(0, Math.round(Number(n) || 0));
    if (count) t.pours[unit.id] = { n: count, oz: unit.oz ?? null };
    else delete t.pours[unit.id];
    return this.setTally(day, session, area, beerId, t);
  }

  adjustPour(day, session, area, beerId, unit, delta) {
    const cur = this.tally(day, session, area, beerId).pours[unit.id]?.n ?? 0;
    return this.setPour(day, session, area, beerId, unit, cur + delta);
  }

  // MARK: Areas

  /** Areas on the sidebar, in order. */
  get areaList() {
    return [...this.areas.values()]
      .filter((a) => !a.deleted)
      .sort((a, b) => a.sortOrder - b.sortOrder || byName(a.name, b.name));
  }

  /** Every area id this phone knows, including deleted ones, so old counts still add up in reports. */
  allAreaIds() {
    return [...this.areas.keys()];
  }

  areaName(id) {
    return this.areas.get(id)?.name ?? AREAS[id]?.title ?? id;
  }

  addArea(name, { sortOrder } = {}) {
    const clean = cleanText(name, 40);
    if (!clean) return null;
    const order = sortOrder ?? (Math.max(-1, ...this.areaList.map((a) => a.sortOrder)) + 1);
    const id = `area-${crypto.randomUUID().slice(0, 8)}`;
    this.areas.set(id, { id, name: clean, sortOrder: order, deleted: false, editedAt: Date.now(), deviceId: this.state.deviceId });
    this.outbox.areas.add(id);
    this.localEdited({});
    return id;
  }

  /** Adds Keg Room and Bar to a business that has no areas yet. */
  addDefaultAreas() {
    DEFAULT_AREAS.forEach((a, i) => {
      if (this.areas.has(a.id)) return;
      this.areas.set(a.id, { id: a.id, name: a.name, sortOrder: i, deleted: false, editedAt: Date.now(), deviceId: this.state.deviceId });
      this.outbox.areas.add(a.id);
    });
    this.saveMeta();
  }

  updateArea(id, patch) {
    const cur = this.areas.get(id);
    if (!cur) return;
    this.areas.set(id, { ...cur, ...patch, editedAt: Date.now(), deviceId: this.state.deviceId });
    this.outbox.areas.add(id);
    this.localEdited({});
  }

  renameArea(id, raw) {
    const name = cleanText(raw, 40);
    if (name) this.updateArea(id, { name });
  }

  /** Hides an area. Its past counts stay in old reports. */
  deleteArea(id) {
    this.updateArea(id, { deleted: true });
  }

  moveArea(id, direction) {
    const list = this.areaList;
    const i = list.findIndex((a) => a.id === id);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((a, index) => {
      if (a.sortOrder !== index) this.updateArea(a.id, { sortOrder: index });
    });
  }

  /** Copies one day's counts for an area into another day and session. Returns how many beers changed. */
  copyCounts(fromDay, fromSession, toDay, toSession, area) {
    let changed = 0;
    for (const b of this.brandList) {
      const t = this.tally(fromDay, fromSession, area, b.id);
      if (this.setTally(toDay, toSession, area, b.id, { cases: t.cases, sixPacks: t.sixPacks, singles: t.singles, tenths: t.tenths, pours: t.pours })) changed += 1;
    }
    return changed;
  }

  clearArea(day, session, area) {
    let changed = 0;
    for (const b of this.brandList) {
      if (this.setTally(day, session, area, b.id, emptyTally())) changed += 1;
    }
    return changed;
  }

  addBeers(names, section = 'beer') {
    let order = Math.max(-1, ...[...this.brands.values()].map((b) => b.sortOrder)) + 1;
    const now = Date.now();
    const added = [];
    for (const raw of names) {
      const name = cleanText(raw, 200);
      if (!name) continue;
      const beer = {
        id: crypto.randomUUID(),
        name,
        sortOrder: order++,
        deleted: false,
        editedAt: now,
        deviceId: this.state.deviceId,
        section: normalizeSection(section),
      };
      this.brands.set(beer.id, beer);
      this.outbox.beers.add(beer.id);
      added.push(beer.id);
    }
    if (added.length) this.localEdited({ beerIds: added });
    return added.length;
  }

  updateBeer(id, patch) {
    const cur = this.brands.get(id);
    if (!cur) return;
    const next = { ...cur, ...patch, editedAt: Date.now(), deviceId: this.state.deviceId };
    this.brands.set(id, next);
    this.outbox.beers.add(id);
    this.localEdited({ beerIds: [id] });
  }

  renameBeer(id, raw) {
    const name = cleanText(raw, 200);
    if (name) this.updateBeer(id, { name });
  }

  deleteBeer(id) {
    this.updateBeer(id, { deleted: true });
  }

  moveBeer(id, direction) {
    const beer = this.brands.get(id);
    if (!beer) return;
    const list = this.brandList.filter((b) => normalizeSection(b.section) === normalizeSection(beer.section));
    const i = list.findIndex((b) => b.id === id);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((b, index) => {
      if (b.sortOrder !== index) this.updateBeer(b.id, { sortOrder: index });
    });
  }

  setUserName(raw) {
    const name = cleanText(raw, MAX_PERSON_NAME);
    this.state.userName = name;
    this.saveMeta();
  }

  localEdited({ countKeys = [], beerIds = [] }) {
    this.persist(countKeys, beerIds);
    this.saveMeta();
    this.onLocalEdit?.();
    this.emit();
  }

  // MARK: Remote changes

  /**
   * Applies a pull from the server.
   * - Anything not waiting to upload takes the server's value.
   * - Anything still waiting is compared by edit time; the newer value wins and the
   *   local edit is dropped from the outbox.
   */
  applyRemote(pull) {
    const touchedCounts = new Set();
    const touchedBeers = new Set();

    for (const r of pull.areas ?? []) {
      const incoming = areaFromRemote(r);
      const local = this.areas.get(incoming.id);
      // Keep this phone's copy when it is newer, even if the server's copy arrives late or stale.
      if (!local || !isNewer(local, incoming)) {
        this.areas.set(incoming.id, incoming);
        if (local) this.outbox.areas.delete(incoming.id);
      }
    }

    for (const r of pull.beers ?? []) {
      const incoming = brandFromRemote(r);
      const local = this.brands.get(incoming.id);
      // Keep this phone's copy when it is newer, even if the server's copy arrives late or stale.
      if (!local || !isNewer(local, incoming)) {
        this.brands.set(incoming.id, incoming);
        touchedBeers.add(incoming.id);
        if (local) this.outbox.beers.delete(incoming.id);
      }
    }

    for (const row of pull.counts ?? []) {
      if (!isAreaId(row.tab) || (row.session !== 'am' && row.session !== 'pm')) continue;
      for (const [beerId, cell] of Object.entries(row.rows ?? {})) {
        const key = countKey(row.date, row.session, row.tab, beerId);
        const incoming = entryFromRemote(cell);
        const local = this.counts.get(key);
        if (!local || !isNewer(local, incoming)) {
          this.counts.set(key, incoming);
          touchedCounts.add(key);
          if (local) this.outbox.counts.delete(key);
        }
      }
    }

    this.persist([...touchedCounts], [...touchedBeers]);
    this.saveMeta();
    this.emit();
  }

  /** Replaces everything on this phone (used when joining a business). */
  async replaceAll(pull) {
    this.counts.clear();
    this.brands.clear();
    this.areas.clear();
    this.outbox = { counts: new Set(), beers: new Set(), areas: new Set() };
    await Promise.all([db.clear('counts'), db.clear('beers')]);
    this.applyRemote(pull);
  }

  /** Deletes every beer and count on this phone. */
  async eraseAll() {
    this.counts.clear();
    this.brands.clear();
    this.areas.clear();
    this.outbox = { counts: new Set(), beers: new Set(), areas: new Set() };
    await Promise.all([db.clear('counts'), db.clear('beers')]);
    this.saveMeta();
    this.emit();
  }

  /** Sets the name from the server unless this phone has a newer change waiting. */
  applyRemoteBusiness(info) {
    if (!info) return;
    if (!this.state.namePending) {
      const name = cleanText(info.name ?? '', MAX_BUSINESS_NAME);
      this.state.businessName = name || null;
      this.state.nameEditedAt = parseTs(info.name_edited_at);
    }
    // Only when the server actually sends defaults; a server without the field must not wipe them.
    if (!this.state.parDefaultsPending && info.par_defaults !== undefined) {
      this.state.parDefaults = normalizeParDefaults(info.par_defaults);
      this.state.parDefaultsEditedAt = parseTs(info.par_defaults_edited_at);
    }
    if (!this.state.salesUnitsPending && info.sales_units !== undefined) {
      this.state.salesUnits = info.sales_units ? normalizeSalesUnits(info.sales_units) : null;
      this.state.salesUnitsEditedAt = parseTs(info.sales_units_edited_at);
    }
  }

  /** Sales units for wine or liquor: the owner's list, or the built-in defaults. Beer has none. */
  salesUnits(section) {
    const sec = normalizeSection(section);
    if (!POUR_SECTIONS.includes(sec)) return [];
    return this.state.salesUnits?.[sec] ?? DEFAULT_SALES_UNITS[sec];
  }

  /** The section's default par, or null when none is set. */
  parDefault(section) {
    return this.state.parDefaults?.[normalizeSection(section)] ?? null;
  }

  /** Re-orders one section: `ids` is its full list of product ids in the new order. */
  reorderBeers(section, ids) {
    const sec = normalizeSection(section);
    ids.forEach((id, index) => {
      const b = this.brands.get(id);
      if (b && normalizeSection(b.section) === sec && b.sortOrder !== index) this.updateBeer(id, { sortOrder: index });
    });
  }
}

/** Keeps only the sections we know, as whole numbers (or null). */
export function normalizeParDefaults(raw) {
  const out = { beer: null, wine: null, liquor: null };
  for (const s of Object.keys(out)) {
    const n = Number(raw?.[s]);
    if (raw?.[s] != null && Number.isFinite(n) && n >= 0) out[s] = Math.round(n);
  }
  return out;
}


/** Both sections' unit lists, cleaned. A section missing from the server keeps the built-in defaults. */
export function normalizeSalesUnits(raw) {
  const out = {};
  for (const sec of POUR_SECTIONS) out[sec] = Array.isArray(raw?.[sec]) ? cleanUnitList(raw[sec]) : DEFAULT_SALES_UNITS[sec];
  return out;
}

/** A bottle size from the list, or null for the default (750 ml). */
export const cleanBottleMl = (ml) => (BOTTLE_SIZES.includes(Number(ml)) ? Number(ml) : null);
