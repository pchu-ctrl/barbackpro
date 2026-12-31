// Builds the Excel report by hand (same layout and styles as the iPhone and Android apps):
// one tab per day, live formulas, no third-party library.
import { countKey, tallyIsEmpty, tallyTotal, roundQty, bottleOz, dayFromString, sectionUnits } from './model.js';

const enc = new TextEncoder();

/**
 * One day's numbers: one column per area, then Deliveries and Sales (both per business).
 * Pass `brands` and `areas` to report on a different list than the current products and areas.
 */
export function dayReport(store, day, { brands = store.brandList, areas = store.areaList } = {}) {
  areas = areas.map((a) => ({ id: a.id, name: a.name }));
  const rows = brands.map((b) => {
    const t = (s, a) => store.tally(day, s, a, b.id);
    return {
      brand: b.name,
      section: b.section ?? 'beer',
      bottleMl: b.bottleMl ?? null,
      am: Object.fromEntries(areas.map((a) => [a.id, t('am', a.id)])),
      pm: Object.fromEntries(areas.map((a) => [a.id, t('pm', a.id)])),
      delivered: t('am', 'delivered'),
      sales: t('pm', 'sales'),
    };
  });

  // Who entered each session's numbers, in the order they first counted.
  const names = (parts) => {
    const entries = [];
    for (const b of brands) {
      for (const [s, a] of parts) {
        const e = store.counts.get(countKey(day, s, a, b.id));
        if (e && !tallyIsEmpty(e)) entries.push(e);
      }
    }
    entries.sort((x, y) => x.editedAt - y.editedAt);
    const seen = new Set();
    const out = [];
    for (const e of entries) {
      const n = (e.editedBy ?? '').trim();
      if (n && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  };

  return {
    date: day,
    areas,
    rows,
    amCountedBy: names([...areas.map((a) => ['am', a.id]), ['am', 'delivered']]),
    pmCountedBy: names([...areas.map((a) => ['pm', a.id]), ['pm', 'sales']]),
  };
}

/** Returns the .xlsx file as bytes. `days` is a list of dayReport() results. */
export function buildWorkbook(days) {
  return zip(workbookFiles(days));
}

/** The files inside the daily report workbook, ready to zip. */
export function workbookFiles(days) {
  const names = [];
  const used = new Set();
  for (const d of days) {
    const base = sheetName(d.date);
    let n = base;
    let i = 2;
    while (used.has(n)) {
      n = `${base} (${i})`;
      i += 1;
    }
    used.add(n);
    names.push(n);
  }

  const entries = [
    ['[Content_Types].xml', contentTypes(days.length)],
    ['_rels/.rels', ROOT_RELS],
    ['docProps/core.xml', coreProps()],
    ['docProps/app.xml', APP_PROPS],
    ['xl/workbook.xml', workbook(names)],
    ['xl/_rels/workbook.xml.rels', workbookRels(days.length)],
    ['xl/styles.xml', STYLES],
    ...days.map((d, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(d)]),
  ];
  return entries.map(([name, xml]) => ({ name, data: enc.encode(xml) }));
}

/**
 * The files inside a plain workbook of tables, ready to zip.
 * Each table is { name, columns: [{ title, width, date }], rows: [[...]] }. A date column holds yyyy-MM-dd days.
 */
export function tableWorkbookFiles(tables) {
  const entries = [
    ['[Content_Types].xml', contentTypes(tables.length)],
    ['_rels/.rels', ROOT_RELS],
    ['docProps/core.xml', coreProps('BarBack Pro data export')],
    ['docProps/app.xml', APP_PROPS],
    ['xl/workbook.xml', workbook(tables.map((t) => t.name), { headerRows: '$1:$1', activeTab: 0 })],
    ['xl/_rels/workbook.xml.rels', workbookRels(tables.length)],
    ['xl/styles.xml', STYLES],
    ...tables.map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, tableSheet(t)]),
  ];
  return entries.map(([name, xml]) => ({ name, data: enc.encode(xml) }));
}

function tableSheet({ columns, rows }) {
  const letters = columns.map((_, i) => colName(i + 1));
  const lastRef = `${letters[letters.length - 1]}${rows.length + 1}`;
  const out = [row(1, 22, columns.map((c, i) => str(`${letters[i]}1`, c.title, S.header)))];
  rows.forEach((values, r) => {
    const cells = [];
    values.forEach((v, i) => {
      if (v == null || v === '') return;
      const ref = `${letters[i]}${r + 2}`;
      if (columns[i].date) cells.push(num(ref, excelSerial(v), S.tableDate));
      else cells.push(typeof v === 'number' ? num(ref, v, 0) : str(ref, v, 0));
    });
    out.push(row(r + 2, null, cells));
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<dimension ref="A1:${lastRef}"/>`
    + `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    + `<sheetFormatPr defaultRowHeight="16"/>`
    + `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? 12}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${out.join('')}</sheetData>`
    + `<autoFilter ref="A1:${lastRef}"/>`
    + `</worksheet>`;
}

// MARK: - Worksheet

const S = {
  title: 1, dateLabel: 2, dateValue: 3, header: 4,
  amGroup: 5, pmGroup: 6, amSub: 7, pmSub: 8,
  brand: 9, amData: 10, pmData: 11, totalCol: 12, plain: 13, variance: 14,
  sumLabel: 15, sumNumber: 16, sumVariance: 17, note: 18, tableDate: 19,
};

function colName(n) {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}

function sheet(day) {
  const first = 6;
  const count = Math.max(day.rows.length, 1);
  const last = first + count - 1;
  const totalRow = last + 1;
  const noteRow = totalRow + 2;
  const n = day.areas.length;
  const out = [];

  // Column layout: A brand | AM areas | AM Delivered | AM TOTAL | PM areas | PM TOTAL | Usage | Sales | Variance
  const amFirst = 2;
  const amLastData = amFirst + n;          // Delivered sits here
  const amTotal = amLastData + 1;
  const pmFirst = amTotal + 1;
  const pmTotal = pmFirst + n;
  const usageCol = pmTotal + 1;
  const salesCol = usageCol + 1;
  const varCol = salesCol + 1;
  const lastCol = varCol;
  const L = colName;
  const amCols = Array.from({ length: n }, (_, i) => amFirst + i);
  const pmCols = Array.from({ length: n }, (_, i) => pmFirst + i);

  out.push(row(1, 34, [str('A1', 'DAILY BEERS COUNTS', S.title), ...Array.from({ length: lastCol - 1 }, (_, i) => blank(`${L(i + 2)}1`, S.title))]));
  out.push(row(2, 22, [str('A2', 'DATE:', S.dateLabel), num('B2', excelSerial(day.date), S.dateValue)]));
  const countedBy = countedByText(day);
  if (countedBy) out.push(row(3, 20, [str('A3', 'COUNTED BY:', S.dateLabel), str('B3', countedBy, S.dateLabel)]));

  // Row 4: group headers. Row 5: sub headers.
  const r4 = [[1, 'Brand', S.header]];
  const r5 = [[1, null, S.header]];
  r4.push([amFirst, 'AM COUNT', S.amGroup]); r5.push(...amCols.map((c, i) => [c, day.areas[i].name, S.amSub]));
  r5.push([amLastData, 'Delivered', S.amSub]); r4.push([amLastData, null, S.amGroup]);
  r4.push([amTotal, null, S.amGroup]); r5.push([amTotal, 'TOTAL', S.amSub]);
  r4.push([pmFirst, 'PM COUNT', S.pmGroup]); r5.push(...pmCols.map((c, i) => [c, day.areas[i].name, S.pmSub]));
  r4.push([pmTotal, null, S.pmGroup]); r5.push([pmTotal, 'TOTAL', S.pmSub]);
  r4.push([usageCol, 'Usage', S.header], [salesCol, 'Sales', S.header], [varCol, 'Variance', S.header]);
  r5.push([usageCol, null, S.header], [salesCol, null, S.header], [varCol, null, S.header]);
  // Fill group cells across the block so every cell exists.
  const fill = (list) => {
    const byCol = new Map(list.map(([c, v, s]) => [c, [v, s]]));
    const out2 = [];
    for (let c = 1; c <= lastCol; c += 1) {
      const [v, s] = byCol.get(c) ?? [null, S.header];
      out2.push(v ? str(`${L(c)}${list === r4 ? 4 : 5}`, v, s) : blank(`${L(c)}${list === r4 ? 4 : 5}`, s));
    }
    return out2;
  };
  out.push(row(4, 22, fill(r4)));
  out.push(row(5, 22, fill(r5)));

  if (day.rows.length === 0) out.push(row(first, 20, [str(`A${first}`, 'No beers set up', S.brand)]));

  // Nothing entered for PM yet: leave PM, Sales, Usage and Variance blank.
  const pmCounted = day.rows.some((r) => Object.values(r.pm).some((t) => !tallyIsEmpty(t)) || !tallyIsEmpty(r.sales));

  day.rows.forEach((r, i) => {
    const rn = first + i;
    const size = caseSize(r.section);
    const amVals = day.areas.map((a) => tallyTotal(r.am[a.id], r.section, r.bottleMl));
    const pmVals = day.areas.map((a) => tallyTotal(r.pm[a.id], r.section, r.bottleMl));
    const amSum = roundQty(amVals.reduce((x, y) => x + y, 0) + tallyTotal(r.delivered, r.section, r.bottleMl));
    const pmSum = roundQty(pmVals.reduce((x, y) => x + y, 0));
    const usage = roundQty(amSum - pmSum);
    const variance = roundQty(usage - tallyTotal(r.sales, r.section, r.bottleMl));
    const cells = [str(`A${rn}`, r.brand, S.brand)];
    day.areas.forEach((a, k) => cells.push(tally(`${L(amFirst + k)}${rn}`, r.am[a.id], S.amData, size, r.bottleMl)));
    cells.push(tally(`${L(amLastData)}${rn}`, r.delivered, S.amData, size, r.bottleMl));
    cells.push(formula(`${L(amTotal)}${rn}`, n || true ? `SUM(${L(amFirst)}${rn}:${L(amLastData)}${rn})` : '0', amSum, S.totalCol));
    day.areas.forEach((a, k) => cells.push(pmCounted ? tally(`${L(pmFirst + k)}${rn}`, r.pm[a.id], S.pmData, size, r.bottleMl) : blank(`${L(pmFirst + k)}${rn}`, S.pmData)));
    if (n) {
      cells.push(formula(`${L(pmTotal)}${rn}`, `IF(COUNT(${L(pmFirst)}${rn}:${L(pmTotal - 1)}${rn})=0,"",SUM(${L(pmFirst)}${rn}:${L(pmTotal - 1)}${rn}))`, pmCounted ? pmSum : null, S.totalCol));
    } else {
      cells.push(formula(`${L(pmTotal)}${rn}`, '""', null, S.totalCol));
    }
    cells.push(formula(`${L(usageCol)}${rn}`, `IF(${L(pmTotal)}${rn}="","",${L(amTotal)}${rn}-${L(pmTotal)}${rn})`, pmCounted ? usage : null, S.totalCol));
    cells.push(pmCounted ? tally(`${L(salesCol)}${rn}`, r.sales, S.plain, size, r.bottleMl) : blank(`${L(salesCol)}${rn}`, S.plain));
    cells.push(formula(`${L(varCol)}${rn}`, `IF(OR(${L(usageCol)}${rn}="",${L(salesCol)}${rn}=""),"",${L(usageCol)}${rn}-${L(salesCol)}${rn})`, pmCounted ? variance : null, S.variance));
    out.push(row(rn, 20, cells));
  });

  const colSum = (c, value, style) => {
    const range = `${L(c)}${first}:${L(c)}${last}`;
    if (c >= pmFirst && c !== amTotal) {
      return formula(`${L(c)}${totalRow}`, `IF(COUNT(${range})=0,"",SUM(${range}))`, pmCounted ? value : null, style);
    }
    if (c >= usageCol) {
      return formula(`${L(c)}${totalRow}`, `IF(COUNT(${range})=0,"",SUM(${range}))`, pmCounted ? value : null, style);
    }
    return formula(`${L(c)}${totalRow}`, `SUM(${range})`, value, style);
  };
  const colTotals = new Map();
  const add = (c, v) => colTotals.set(c, roundQty((colTotals.get(c) ?? 0) + v));
  day.rows.forEach((r) => {
    day.areas.forEach((a, k) => add(amFirst + k, tallyTotal(r.am[a.id], r.section, r.bottleMl)));
    add(amLastData, tallyTotal(r.delivered, r.section, r.bottleMl));
    day.areas.forEach((a, k) => add(pmFirst + k, tallyTotal(r.pm[a.id], r.section, r.bottleMl)));
    add(salesCol, tallyTotal(r.sales, r.section, r.bottleMl));
  });
  const amSumAll = roundQty([...amCols, amLastData].reduce((x, c) => x + (colTotals.get(c) ?? 0), 0));
  const pmSumAll = roundQty(pmCols.reduce((x, c) => x + (colTotals.get(c) ?? 0), 0));
  const usageAll = roundQty(amSumAll - pmSumAll);
  const salesAll = colTotals.get(salesCol) ?? 0;
  const totals = new Map([[amTotal, amSumAll], [pmTotal, pmSumAll], [usageCol, usageAll], [salesCol, salesAll], [varCol, roundQty(usageAll - salesAll)]]);
  amCols.forEach((c) => totals.set(c, colTotals.get(c) ?? 0));
  totals.set(amLastData, colTotals.get(amLastData) ?? 0);
  pmCols.forEach((c) => totals.set(c, colTotals.get(c) ?? 0));

  const totalCells = [str(`A${totalRow}`, 'TOTAL', S.sumLabel)];
  for (let c = 2; c <= lastCol; c += 1) {
    const style = c === varCol ? S.sumVariance : S.sumNumber;
    totalCells.push(colSum(c, totals.get(c) ?? 0, style));
  }
  out.push(row(totalRow, 22, totalCells));

  out.push(row(noteRow, null, [str(`A${noteRow}`,
    'Counts are entered as 24-cases×24 + 6-packs×6 + singles; open liquor bottles add tenths (0.6); wine and liquor sales in glasses or shots are ounces ÷ ounces per bottle.  Usage = AM Total − PM Total.  Variance = Usage − Sales (red = more beer gone than sold).',
    S.note)]));
  out.push(row(noteRow + 1, null, [str(`A${noteRow + 1}`,
    `Generated by Beer Count on ${new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}.`,
    S.note)]));

  const merges = [`A1:${L(lastCol)}1`, `B2:${L(amTotal)}2`, 'A4:A5'];
  if (n) merges.push(`${L(amFirst)}4:${L(amTotal)}4`, `${L(pmFirst)}4:${L(pmTotal)}4`);
  else merges.push(`${L(amFirst)}4:${L(amTotal)}4`, `${L(pmFirst)}4:${L(pmTotal)}4`);
  merges.push(`${L(usageCol)}4:${L(usageCol)}5`, `${L(salesCol)}4:${L(salesCol)}5`, `${L(varCol)}4:${L(varCol)}5`);

  const cols = [
    '<col min="1" max="1" width="26" customWidth="1"/>',
    `<col min="2" max="${lastCol}" width="11.5" customWidth="1"/>`,
  ].join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>`
    + `<dimension ref="A1:${L(lastCol)}${noteRow + 1}"/>`
    + `<sheetViews><sheetView workbookViewId="0" showGridLines="0" zoomScale="125" zoomScaleNormal="125">`
    + `<pane xSplit="1" ySplit="5" topLeftCell="B6" activePane="bottomRight" state="frozen"/>`
    + `<selection pane="topRight" activeCell="B1" sqref="B1"/>`
    + `<selection pane="bottomLeft" activeCell="A6" sqref="A6"/>`
    + `<selection pane="bottomRight" activeCell="B6" sqref="B6"/>`
    + `</sheetView></sheetViews>`
    + `<sheetFormatPr baseColWidth="10" defaultRowHeight="16"/>`
    + `<cols>${cols}</cols>`
    + `<sheetData>${out.join('')}</sheetData>`
    + `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
    + `<conditionalFormatting sqref="${L(varCol)}${first}:${L(varCol)}${totalRow}">`
    + `<cfRule type="expression" dxfId="0" priority="1"><formula>AND(ISNUMBER(${L(varCol)}${first}),${L(varCol)}${first}&gt;0)</formula></cfRule>`
    + `<cfRule type="expression" dxfId="1" priority="2"><formula>AND(ISNUMBER(${L(varCol)}${first}),${L(varCol)}${first}&lt;0)</formula></cfRule>`
    + `</conditionalFormatting>`
    + `<printOptions horizontalCentered="1"/>`
    + `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>`
    + `<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>`
    + `</worksheet>`;
}

function countedByText(day) {
  const parts = [];
  if (day.amCountedBy.length) parts.push(`AM: ${day.amCountedBy.join(', ')}`);
  if (day.pmCountedBy.length) parts.push(`PM: ${day.pmCountedBy.join(', ')}`);
  return parts.length ? parts.join('  ·  ') : null;
}

// MARK: - Cell helpers

function row(r, height, cells) {
  const ht = height ? ` ht="${height}" customHeight="1"` : '';
  return `<row r="${r}"${ht}>${cells.join('')}</row>`;
}

function blank(ref, s) {
  return `<c r="${ref}" s="${s}"/>`;
}

function str(ref, v, s) {
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

function num(ref, v, s) {
  return `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
}

/** Cached value is included so previews that don't recalculate still show numbers. */
function formula(ref, f, cached, s) {
  if (cached == null) return `<c r="${ref}" s="${s}" t="str"><f>${esc(f)}</f><v></v></c>`;
  return `<c r="${ref}" s="${s}"><f>${esc(f)}</f><v>${cached}</v></c>`;
}

/**
 * A counted cell keeps the breakdown as a formula: =2*24+1*6+3 for packs, =3+0.6 with an open bottle,
 * and =1+12*5/25.36 for unit sales (12 five-ounce glasses from a 750 ml bottle of 25.36 oz).
 */
function tally(ref, t, s, size = 24, bottleMl = null) {
  const open = t.tenths ? roundQty(t.tenths / 10) : 0;
  const pours = Object.values(t.pours ?? {}).filter((p) => p.n > 0);
  if (t.cases === 0 && t.sixPacks === 0 && !open && !pours.length) return num(ref, t.singles, s);
  const parts = [];
  if (t.cases > 0) parts.push(`${t.cases}*${size}`);
  if (t.sixPacks > 0) parts.push(`${t.sixPacks}*6`);
  if (t.singles > 0) parts.push(`${t.singles}`);
  if (open) parts.push(`${open}`);
  const oz = roundQty(bottleOz(bottleMl));
  let poured = 0;
  for (const p of pours) {
    if (p.oz == null) { parts.push(`${p.n}`); poured += p.n; }
    else { parts.push(`${p.n}*${p.oz}/${oz}`); poured += (p.n * p.oz) / oz; }
  }
  return formula(ref, parts.join('+'), roundQty(t.cases * size + t.sixPacks * 6 + t.singles + open + poured), s);
}

/** Pack size of a case for this section (24 for beer, 12 for wine). */
function caseSize(section) {
  return sectionUnits(section).find((u) => u.id === 'cases')?.size ?? 24;
}

function esc(s) {
  let out = '';
  for (const ch of String(s)) {
    const code = ch.codePointAt(0);
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (ch === '"') out += '&quot;';
    else if (ch === '\t' || ch === '\n' || ch === '\r') out += ch;
    else if (code < 0x20) continue;   // not allowed in XML
    else out += ch;
  }
  return out;
}

/** Excel date serial (days since 1899-12-30) for a yyyy-MM-dd day. */
function excelSerial(day) {
  const [y, m, d] = day.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30);
  return Math.round(ms / 86400000);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Thu Nov 26 2026" — no characters Excel forbids in tab names. */
function sheetName(day) {
  const d = dayFromString(day);
  return `${WEEKDAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}`;
}

// MARK: - Package parts

function contentTypes(sheetCount) {
  const sheets = Array.from({ length: Math.max(sheetCount, 1) }, (_, i) =>
    `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
    + sheets
    + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
    + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>`
    + `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>`
    + `</Types>`;
}

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
  + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
  + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
  + `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
  + `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>`
  + `</Relationships>`;

function coreProps(title = 'Daily Beer Counts') {
  const now = new Date().toISOString();
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
    + `<dc:title>${title}</dc:title><dc:creator>Beer Count</dc:creator>`
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>`
    + `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>`
    + `</cp:coreProperties>`;
}

const APP_PROPS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
  + `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Beer Count</Application></Properties>`;

function workbook(names, { headerRows = '$4:$5', activeTab = Math.max(names.length - 1, 0) } = {}) {
  const sheets = names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  const titles = names.map((n, i) =>
    `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">'${esc(n)}'!${headerRows}</definedName>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    + `<bookViews><workbookView activeTab="${activeTab}"/></bookViews>`
    + `<sheets>${sheets}</sheets>`
    + `<definedNames>${titles}</definedNames>`
    + `<calcPr calcId="191029" fullCalcOnLoad="1"/>`
    + `</workbook>`;
}

function workbookRels(sheetCount) {
  const sheets = Array.from({ length: Math.max(sheetCount, 1) }, (_, i) =>
    `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + sheets
    + `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
    + `</Relationships>`;
}

// MARK: - Styles (indexes match the S map above)

const STYLES = (() => {
  const font = (size, { bold = false, italic = false, color }) =>
    `<font>${bold ? '<b/>' : ''}${italic ? '<i/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/><family val="2"/></font>`;
  const fonts = [
    font(11, { color: '1F2937' }),                       // 0 body
    font(11, { bold: true, color: '1F2937' }),           // 1 bold
    font(18, { bold: true, color: 'FFFFFF' }),           // 2 title
    font(11, { bold: true, color: 'FFFFFF' }),           // 3 header
    font(9, { italic: true, color: '6B7280' }),          // 4 note
    font(12, { bold: true, color: '1F3A5F' }),           // 5 date
    font(11, { bold: true, color: '5C3A00' }),           // 6 AM group
    font(11, { bold: true, color: '143A5F' }),           // 7 PM group
  ];
  const fill = (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    fill('1F3A5F'), fill('F6C453'), fill('FCE7B2'), fill('FFF8E6'),
    fill('9CC3E6'), fill('D6E6F5'), fill('F2F7FC'), fill('EEF0F3'), fill('E2E5EA'),
  ];
  const thin = '<left style="thin"><color rgb="FFC9CED6"/></left><right style="thin"><color rgb="FFC9CED6"/></right>';
  const borders = [
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    `<border>${thin}<top style="thin"><color rgb="FFC9CED6"/></top><bottom style="thin"><color rgb="FFC9CED6"/></bottom><diagonal/></border>`,
    `<border>${thin}<top style="medium"><color rgb="FF1F3A5F"/></top><bottom style="medium"><color rgb="FF1F3A5F"/></bottom><diagonal/></border>`,
  ];
  const xf = ({ numFmt = 0, font = 0, fill = 0, border = 0, h = null, v = 'center', wrap = false, indent = 0 } = {}) => {
    let a = `vertical="${v}"`;
    if (h) a += ` horizontal="${h}"`;
    if (wrap) a += ' wrapText="1"';
    if (indent > 0) a += ` indent="${indent}"`;
    return `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${a}/></xf>`;
  };
  const xfs = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    xf({ font: 2, fill: 2, h: 'center' }),
    xf({ font: 1, h: 'left' }),
    xf({ numFmt: 164, font: 5, h: 'left' }),
    xf({ font: 3, fill: 2, border: 1, h: 'center', wrap: true }),
    xf({ font: 6, fill: 3, border: 1, h: 'center' }),
    xf({ font: 7, fill: 6, border: 1, h: 'center' }),
    xf({ font: 1, fill: 4, border: 1, h: 'center', wrap: true }),
    xf({ font: 1, fill: 7, border: 1, h: 'center', wrap: true }),
    xf({ font: 1, border: 1, h: 'left', indent: 1 }),
    xf({ numFmt: 0, fill: 5, border: 1, h: 'center' }),
    xf({ numFmt: 0, fill: 8, border: 1, h: 'center' }),
    xf({ numFmt: 0, font: 1, fill: 9, border: 1, h: 'center' }),
    xf({ numFmt: 0, border: 1, h: 'center' }),
    xf({ numFmt: 167, font: 1, border: 1, h: 'center' }),
    xf({ font: 1, fill: 10, border: 2, h: 'left', indent: 1 }),
    xf({ numFmt: 0, font: 1, fill: 10, border: 2, h: 'center' }),
    xf({ numFmt: 167, font: 1, fill: 10, border: 2, h: 'center' }),
    xf({ font: 4, h: 'left' }),
    xf({ numFmt: 168, h: 'left' }),
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
    + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<numFmts count="3"><numFmt numFmtId="164" formatCode="dddd, mmmm d, yyyy"/><numFmt numFmtId="167" formatCode="+General;-General;0"/><numFmt numFmtId="168" formatCode="yyyy\\-mm\\-dd"/></numFmts>`
    + `<fonts count="${fonts.length}">${fonts.join('')}</fonts>`
    + `<fills count="${fills.length}">${fills.join('')}</fills>`
    + `<borders count="${borders.length}">${borders.join('')}</borders>`
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>`
    + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>`
    + `<dxfs count="2">`
    + `<dxf><font><b/><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf>`
    + `<dxf><font><b/><color rgb="FF8A5300"/></font><fill><patternFill><bgColor rgb="FFFFEB9C"/></patternFill></fill></dxf>`
    + `</dxfs>`
    + `<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>`
    + `</styleSheet>`;
})();

// MARK: - Zip

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Same as zip(), but compressed where the browser can do it. Older browsers get a bigger file. */
export async function zipCompressed(files) {
  let canDeflate = false;
  try {
    canDeflate = !!new CompressionStream('deflate-raw');
  } catch { /* not in this browser */ }
  if (!canDeflate) return zip(files);
  const packed = [];
  for (const f of files) {
    const stream = new Blob([f.data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    packed.push({ ...f, deflated: new Uint8Array(await new Response(stream).arrayBuffer()) });
  }
  return zip(packed);
}

/** Each file is { name, data }, stored as is, or with `deflated` holding its compressed bytes. */
export function zip(files) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const { name, data, deflated } of files) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const size = data.length;
    const body = deflated ?? data;
    const method = deflated ? 8 : 0;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);          // UTF-8 names
    local.setUint16(8, method, true);          // 0 stored, 8 deflated
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, body.length, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, body);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, method, true);
    cd.setUint16(12, time, true);
    cd.setUint16(14, date, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, body.length, true);
    cd.setUint32(24, size, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);

    offset += 30 + nameBytes.length + body.length;
  }

  const cdSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);

  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const total = all.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of all) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}
