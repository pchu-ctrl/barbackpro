// The shapes the count screen and the report share. Same rules as the native apps.

export const AREAS = {
  kegRoom: { title: 'Keg Room', hint: 'Count everything in the keg room' },
  bar: { title: 'Bar', hint: 'Count everything at the bar' },
  delivered: { title: 'Delivered', hint: 'How many were delivered this morning' },
  sales: { title: 'Sales', hint: 'How many were sold today' },
};

/** The places you count in each session, in report order. */
export const SESSION_AREAS = {
  am: ['kegRoom', 'bar', 'delivered'],
  pm: ['kegRoom', 'bar', 'sales'],
};

/** Pack sizes for the three counters on each row. */
export const UNITS = [
  { id: 'cases', size: 24, label: '24 Case', short: '24 CS' },
  { id: 'sixPacks', size: 6, label: '6 Pack', short: '6 PK' },
  { id: 'singles', size: 1, label: 'Single', short: 'EA' },
];

/** Sales and deliveries are stored once per day, whichever session they were entered in. */
export const isDaily = (area) => area === 'delivered' || area === 'sales';
/** Deliveries happen in the morning and Sales at the end of the day; areas count both sessions. */
export const sessionsFor = (area) => (area === 'delivered' ? ['am'] : area === 'sales' ? ['pm'] : ['am', 'pm']);
/** Areas get their own ids (Keg Room, Bar, Bar 2...). Deliveries and Sales are fixed. */
export const DEFAULT_AREAS = [
  { id: 'kegRoom', name: 'Keg Room' },
  { id: 'bar', name: 'Bar' },
];
export const isAreaId = (id) => /^[A-Za-z0-9-]{1,40}$/.test(String(id ?? ''));

/** Beer, wine and liquor. Each section decides how its items are counted. */
export const SECTIONS = {
  beer: {
    title: 'Beer',
    units: [
      { id: 'cases', size: 24, label: '24 Case', short: '24 CS' },
      { id: 'sixPacks', size: 6, label: '6 Pack', short: '6 PK' },
      { id: 'singles', size: 1, label: 'Single', short: 'EA' },
    ],
  },
  wine: {
    title: 'Wine',
    units: [
      { id: 'cases', size: 12, label: '12 Case', short: '12 CS' },
      { id: 'singles', size: 1, label: 'Bottle', short: 'EA' },
    ],
  },
  liquor: {
    title: 'Liquor',
    // Open bottles are counted in tenths: 6 means 0.6 of a bottle (two open bottles can add up past 1).
    // Deliveries are always full bottles, so they show cases and bottles instead (see unitsForArea).
    units: [
      { id: 'cases', size: 12, label: '12 Case', short: '12 CS', deliveredOnly: true },
      { id: 'singles', size: 1, label: 'Bottle', short: 'BTL', deliveredShort: 'EA' },
      { id: 'tenths', size: 0.1, label: 'Open bottle', short: 'OPEN', tenths: true, notDelivered: true },
    ],
  },
};
export const SECTION_ORDER = ['beer', 'wine', 'liquor'];
export const normalizeSection = (s) => (SECTIONS[s] ? s : 'beer');
export const sectionUnits = (section) => SECTIONS[normalizeSection(section)].units;
/** The counters an area shows: liquor deliveries are cases and bottles, liquor counts are bottles and open bottles. */
export const unitsForArea = (section, area) => {
  const delivered = area === 'delivered';
  return sectionUnits(section)
    .filter((u) => (delivered ? !u.notDelivered : !u.deliveredOnly))
    .map((u) => (delivered && u.deliveredShort ? { ...u, short: u.deliveredShort } : u));
};

export const emptyTally = () => ({ cases: 0, sixPacks: 0, singles: 0, tenths: 0, pours: {} });
/** Rounds to two decimal places, so sums of open bottles and glasses don't show float noise (0.1 + 0.2). */
export const roundQty = (n) => Math.round(n * 100) / 100;
/** A bottle count for display: 12, 3.6, 2.37, -0.4. */
export const fmtQty = (n) => String(roundQty(n || 0));

// MARK: Sales units (wine and liquor)

/** Sections whose sales are entered in units (glasses, shots) instead of bottles. */
export const POUR_SECTIONS = ['wine', 'liquor'];
export const isPourSection = (s) => POUR_SECTIONS.includes(s);
/** Built-in units, used until the owner edits them. oz null means a full bottle. */
export const DEFAULT_SALES_UNITS = {
  wine: [
    { id: 'bottle', name: 'Bottle', oz: null },
    { id: 'glass5', name: '5 oz glass', oz: 5 },
    { id: 'glass9', name: '9 oz glass', oz: 9 },
  ],
  liquor: [
    { id: 'single', name: 'Single', oz: 1.5 },
    { id: 'double', name: 'Double', oz: 3 },
  ],
};
export const MAX_SALES_UNITS = 12;
export const BOTTLE_SIZES = [375, 750, 1000, 1750];
export const DEFAULT_BOTTLE_ML = 750;
const ML_PER_OZ = 29.5735;
/** Ounces in a bottle of this size (750 ml is about 25.4 oz). */
export const bottleOz = (ml) => (ml || DEFAULT_BOTTLE_ML) / ML_PER_OZ;
export const isUnitId = (id) => /^[A-Za-z0-9-]{1,40}$/.test(String(id ?? ''));

/** Keeps valid units only: an id, a name, and a size in oz (null = full bottle). */
export function cleanUnitList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const u of raw) {
    if (!u || !isUnitId(u.id) || seen.has(u.id)) continue;
    const name = cleanText(u.name ?? '', 30);
    if (!name) continue;
    const oz = Number(u.oz);
    seen.add(u.id);
    out.push({ id: u.id, name, oz: u.oz != null && Number.isFinite(oz) && oz > 0 && oz <= 200 ? Math.round(oz * 100) / 100 : null });
    if (out.length >= MAX_SALES_UNITS) break;
  }
  return out;
}

/** Unit sales on one entry: { unitId: { n, oz } } with whole counts above zero. */
export function cleanPours(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, p] of Object.entries(raw)) {
    const n = Math.round(Number(p?.n));
    if (!isUnitId(id) || !Number.isFinite(n) || n <= 0) continue;
    const oz = Number(p.oz);
    out[id] = { n: Math.min(n, 100000), oz: p.oz != null && Number.isFinite(oz) && oz > 0 ? oz : null };
  }
  return out;
}

export const poursEqual = (a = {}, b = {}) => {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => b[k] && b[k].n === a[k].n && (b[k].oz ?? null) === (a[k].oz ?? null));
};

/** Bottles in some unit sales: a full-bottle unit counts 1, a glass counts its ounces over the bottle's. */
export function poursBottles(pours, bottleMl) {
  let n = 0;
  for (const p of Object.values(pours ?? {})) n += p.oz == null ? p.n : (p.n * p.oz) / bottleOz(bottleMl);
  return n;
}

/** Bottles in a tally, using the section's pack sizes (beer by default), plus any unit sales. */
export const tallyTotal = (t, section = 'beer', bottleMl = null) =>
  roundQty(sectionUnits(section).reduce((n, u) => n + (t[u.id] || 0) * u.size, 0) + poursBottles(t.pours, bottleMl));
export const tallyIsEmpty = (t) => !t.cases && !t.sixPacks && !t.singles && !t.tenths
  && !Object.values(t.pours ?? {}).some((p) => p.n > 0);

/** "yyyy-MM-dd|am|bar|<beer id>". Delivered and Sales use "day" instead of am/pm. */
export function countKey(date, session, area, beerId) {
  const s = isDaily(area) ? 'day' : session;
  return `${date}|${s}|${area}|${beerId}`;
}

export function parseCountKey(key) {
  const parts = String(key).split('|');
  if (parts.length !== 4) return null;
  const [date, s, area, beerId] = parts;
  if (!isAreaId(area)) return null;
  let session;
  if (area === 'delivered') session = 'am';
  else if (area === 'sales') session = 'pm';
  else if (s === 'am' || s === 'pm') session = s;
  else return null;
  return { date, session, area, beerId };
}

/** Local calendar day as yyyy-MM-dd. */
export function localDay(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + n));
}

export function dayFromString(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Collapses runs of whitespace, trims, and caps the length. */
export function cleanText(raw, max) {
  return String(raw ?? '').split(/\s+/).filter(Boolean).join(' ').slice(0, max).trim();
}

/** Server timestamps have microseconds; JavaScript keeps milliseconds. */
export function parseTs(s) {
  if (!s) return null;
  const t = Date.parse(String(s).replace(/(\.\d{3})\d+/, '$1'));
  return Number.isNaN(t) ? null : t;
}

export const iso = (ms) => new Date(ms).toISOString();
