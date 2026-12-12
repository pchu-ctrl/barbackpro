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
    units: [
      { id: 'singles', size: 1, label: 'Bottle', short: 'BTL' },
      { id: 'tenths', size: 0.1, label: 'Open bottle', short: 'OPEN', tenths: true },
    ],
  },
};
export const SECTION_ORDER = ['beer', 'wine', 'liquor'];
export const normalizeSection = (s) => (SECTIONS[s] ? s : 'beer');
export const sectionUnits = (section) => SECTIONS[normalizeSection(section)].units;

export const emptyTally = () => ({ cases: 0, sixPacks: 0, singles: 0, tenths: 0 });
/** Rounds to one decimal place, so sums of open-bottle tenths don't show float noise (0.1 + 0.2). */
export const round1 = (n) => Math.round(n * 10) / 10;
/** A bottle count for display: 12, 3.6, -0.4. */
export const fmtQty = (n) => String(round1(n || 0));
/** Bottles in a tally, using the section's pack sizes (beer by default). */
export const tallyTotal = (t, section = 'beer') =>
  round1(sectionUnits(section).reduce((n, u) => n + (t[u.id] || 0) * u.size, 0));
export const tallyIsEmpty = (t) => !t.cases && !t.sixPacks && !t.singles && !t.tenths;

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
