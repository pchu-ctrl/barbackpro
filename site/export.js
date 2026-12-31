// The full export: everything a business has, as one zip file.
// - "All data.xlsx": daily totals, every count, products, areas, sales units and the team.
// - "Daily reports/": the usual daily report for every day with counts, one workbook per month.
// Products and areas that were removed since are included wherever they have counts.
import { dayReport, workbookFiles, tableWorkbookFiles, zip, zipCompressed } from './report.js';
import { SECTIONS, normalizeSection, isPourSection, DEFAULT_BOTTLE_ML, POUR_SECTIONS, parseCountKey, tallyIsEmpty, tallyTotal, roundQty, localDay } from './model.js';

const MAX_ROWS = 1000000;   // Excel allows 1,048,576 rows in a sheet

/** Lets the page repaint between steps, so a long export doesn't look frozen. */
const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));

const sectionTitle = (b) => SECTIONS[normalizeSection(b?.section)].title;

function localTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${localDay(d)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** File names can't hold these characters on every computer. */
const fileSafe = (s) => String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();

/** Every count with something in it, as { date, session, area, beerId, entry }, oldest first. */
function allCounts(store) {
  const out = [];
  for (const [key, entry] of store.counts) {
    const p = parseCountKey(key);
    if (p && !tallyIsEmpty(entry)) out.push({ ...p, entry });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** The current list plus removed items that still have counts, marked as removed. */
function withRemoved(current, all, usedIds, unknown) {
  const listed = new Set(current.map((x) => x.id));
  const extra = [...usedIds].filter((id) => !listed.has(id)).map((id) => {
    const x = all.get(id);
    return x ? { ...x, name: `${x.name} (removed)` } : { id, name: unknown(id) };
  });
  return [...current, ...extra.sort((a, b) => (a.name < b.name ? -1 : 1))];
}

/** The daily report for one day, with any removed products and areas that were counted that day. */
function fullDayReport(store, day, counts) {
  const usedBeers = new Set(counts.map((c) => c.beerId));
  const usedAreas = new Set(counts.map((c) => c.area).filter((a) => a !== 'delivered' && a !== 'sales'));
  return dayReport(store, day, {
    brands: withRemoved(store.brandList, store.brands, usedBeers, () => 'Unknown product'),
    areas: withRemoved(store.areaList, store.areas, usedAreas, (id) => store.areaName(id)),
  });
}

/** One row per product for the day, with the same sums as the daily report. */
function dailyTotalRows(report) {
  const pmCounted = report.rows.some((r) => Object.values(r.pm).some((t) => !tallyIsEmpty(t)) || !tallyIsEmpty(r.sales));
  const rows = [];
  for (const r of report.rows) {
    const all = [...Object.values(r.am), ...Object.values(r.pm), r.delivered, r.sales];
    if (all.every(tallyIsEmpty)) continue;
    const total = (t) => tallyTotal(t, r.section, r.bottleMl);
    const sum = (list) => roundQty(list.reduce((n, t) => n + total(t), 0));
    const amCount = sum(Object.values(r.am));
    const delivered = total(r.delivered);
    const pm = sum(Object.values(r.pm));
    const sold = total(r.sales);
    const usage = roundQty(amCount + delivered - pm);
    rows.push([report.date, SECTIONS[r.section].title, r.brand, amCount, delivered,
      ...(pmCounted ? [pm, usage, sold, roundQty(usage - sold)] : [null, null, null, null])]);
  }
  return rows;
}

/** Glasses and shots in words: "12 x 5 oz glass". Sizes come from the entry, since a unit can change later. */
function poursText(store, section, pours) {
  const units = new Map(store.salesUnits(section).map((u) => [u.id, u]));
  return Object.entries(pours ?? {}).filter(([, p]) => p.n > 0).map(([id, p]) => {
    const u = units.get(id);
    const size = p.oz == null ? 'bottle' : `${p.oz} oz`;
    return u && (u.oz ?? null) === (p.oz ?? null) ? `${p.n} x ${u.name} (${size})` : `${p.n} x ${size}`;
  }).join(', ');
}

function countRow(store, { date, session, area, beerId, entry }) {
  const b = store.brands.get(beerId);
  return [
    date,
    area === 'delivered' || area === 'sales' ? '' : session.toUpperCase(),
    area === 'delivered' ? 'Deliveries' : area === 'sales' ? 'Sales' : store.areaName(area),
    sectionTitle(b),
    b?.name ?? 'Unknown product',
    entry.cases, entry.sixPacks, entry.singles, roundQty((entry.tenths ?? 0) / 10),
    poursText(store, b?.section, entry.pours),
    tallyTotal(entry, b?.section, b?.bottleMl),
    entry.editedBy ?? '',
    localTime(entry.editedAt),
  ];
}

const col = (title, width = 12, extra = {}) => ({ title, width, ...extra });
const DATE = col('Date', 13, { date: true });

/** One table, or several when it has more rows than a sheet can hold. */
function split(table) {
  if (table.rows.length <= MAX_ROWS) return [table];
  const parts = [];
  for (let i = 0; i < table.rows.length; i += MAX_ROWS) {
    parts.push({ ...table, name: i ? `${table.name} ${parts.length + 1}` : table.name, rows: table.rows.slice(i, i + MAX_ROWS) });
  }
  return parts;
}

function dataTables(store, members, counts, dailyTotals) {
  const byOrder = (a, b) => a.sortOrder - b.sortOrder;
  const products = [...store.brandList, ...[...store.brands.values()].filter((b) => b.deleted).sort(byOrder)];
  const areas = [...store.areaList, ...[...store.areas.values()].filter((a) => a.deleted).sort(byOrder)];
  return [
    ...split({
      name: 'Daily totals',
      columns: [DATE, col('Section'), col('Product', 32), col('AM count'), col('Delivered'), col('PM count'), col('Usage'), col('Sales'), col('Variance')],
      rows: dailyTotals,
    }),
    ...split({
      name: 'All counts',
      columns: [DATE, col('Session', 10), col('Area', 18), col('Section'), col('Product', 32), col('Cases'), col('6 packs'), col('Singles'),
        col('Open bottles', 14), col('Glasses and shots', 30), col('Total bottles', 14), col('Counted by', 18), col('Last changed', 18)],
      rows: counts.map((c) => countRow(store, c)),
    }),
    {
      name: 'Products',
      columns: [col('Section'), col('Product', 32), col('Par'), col('Bottle size (ml)', 16), col('Status')],
      rows: products.map((b) => [
        sectionTitle(b), b.name, b.par ?? store.parDefault(b.section),
        isPourSection(b.section) ? b.bottleMl ?? DEFAULT_BOTTLE_ML : null,
        b.deleted ? 'Removed' : 'Active',
      ]),
    },
    {
      name: 'Areas',
      columns: [col('Area', 24), col('Status')],
      rows: areas.map((a) => [a.name, a.deleted ? 'Removed' : 'Active']),
    },
    {
      name: 'Sales units',
      columns: [col('Section'), col('Unit', 24), col('Size (oz)')],
      rows: POUR_SECTIONS.flatMap((s) => store.salesUnits(s).map((u) => [SECTIONS[s].title, u.name, u.oz ?? 'Full bottle'])),
    },
    {
      name: 'Team',
      columns: [col('Name', 24), col('Email', 32), col('Role'), col('Joined', 18)],
      rows: (members ?? []).map((m) => [m.name ?? '', m.email ?? '', m.role === 'owner' ? 'Owner' : 'Staff', localTime(Date.parse(m.joined_at))]),
    },
  ];
}

/**
 * Builds the zip from this device's copy, which must be up to date first (see engine.pullEverything).
 * Returns { blob, name, days, from, to }.
 */
export async function buildFullExport(store, members, onProgress = () => {}) {
  const counts = allCounts(store);
  const byDay = new Map();
  for (const c of counts) {
    if (!byDay.has(c.date)) byDay.set(c.date, []);
    byDay.get(c.date).push(c);
  }
  const days = [...byDay.keys()];
  const months = new Map();
  for (const day of days) {
    const month = day.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(day);
  }

  const files = [];
  const dailyTotals = [];
  let done = 0;
  for (const [month, monthDays] of months) {
    onProgress(`Building reports, month ${done + 1} of ${months.size}…`);
    await breathe();
    const reports = monthDays.map((day) => fullDayReport(store, day, byDay.get(day)));
    for (const r of reports) for (const row of dailyTotalRows(r)) dailyTotals.push(row);
    files.push({ name: `Daily reports/Beer Counts ${month}.xlsx`, data: await zipCompressed(workbookFiles(reports)) });
    done += 1;
  }

  onProgress('Putting the file together…');
  await breathe();
  files.unshift({ name: 'All data.xlsx', data: await zipCompressed(tableWorkbookFiles(dataTables(store, members, counts, dailyTotals))) });

  const business = fileSafe(store.state.businessName) || 'Business';
  return {
    blob: new Blob([zip(files)], { type: 'application/zip' }),
    name: `BarBack Pro export - ${business} - ${localDay()}.zip`,
    days: days.length,
    from: days[0] ?? null,
    to: days[days.length - 1] ?? null,
  };
}
