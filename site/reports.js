// Reports: works out last-7-day figures from this phone's counts and draws the charts.
// Everything is calculated on the phone, so no data leaves it and nothing new is stored.
import { tallyTotal, roundQty, addDays, localDay, dayFromString, parseCountKey } from './model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// Chart colours follow the theme: black, amber and greys in light mode; white, amber and greys in dark mode.
const isDark = () => document.documentElement.dataset.theme === 'dark'
  || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
const CHART = {
  light: { palette: ['#111111', '#d97706', '#6b6b6b', '#fbbf24', '#bdbdbd'], other: '#e3e3e3', gap: '#ffffff', done: '#111111', partial: '#fbbf24' },
  dark: { palette: ['#f2f2f2', '#f5a524', '#8a8a8a', '#b45309', '#4d4d4d'], other: '#2e2e2e', gap: '#161616', done: '#f2f2f2', partial: '#f5a524' },
};
const chartColors = () => CHART[isDark() ? 'dark' : 'light'];

/** Every day from `from` to `to`, inclusive, as yyyy-MM-dd strings. */
export function dayRange(from, to) {
  const list = [];
  for (let d = from; d <= to && list.length < 4000; d = addDays(d, 1)) list.push(d);
  return list;
}

/** The earliest day this phone has any count for, or null if there are none. */
export function firstCountDay(store) {
  let first = null;
  for (const key of store.counts.keys()) {
    const p = parseCountKey(key);
    if (p && (!first || p.date < first)) first = p.date;
  }
  return first;
}

/** Last `days` days ending on `endDay`. */
export function weekData(store, endDay = localDay(), days = 7) {
  return reportData(store, Array.from({ length: days }, (_, i) => addDays(endDay, i - days + 1)));
}

/**
 * Figures for the days in `dayList` (in order).
 * A day's usage only counts when both AM and PM counts exist, so a half-finished day
 * doesn't show everything as used.
 */
/** `section` (beer, wine or liquor) limits the sales and variance to that section; null means all products. */
export function reportData(store, dayList, section = null) {
  const days = dayList.length;
  const beers = store.brandList;
  const inScope = (b) => !section || (b.section ?? 'beer') === section;
  const today = localDay();
  const perBeer = new Map(beers.filter(inScope).map((b) => [b.id, { id: b.id, name: b.name, sold: 0, used: 0, variance: 0 }]));
  const dayRows = [];
  const missing = [];

  for (const day of dayList) {
    let amCounted = false;
    let pmCounted = false;
    let soldToday = 0;
    const rows = [];
    for (const b of beers) {
      const t = (s, a) => tallyTotal(store.tally(day, s, a, b.id), b.section, b.bottleMl);
      const areaIds = store.allAreaIds();
      // Rounded to tenths: open liquor bottles are counted in tenths of a bottle.
      const amT = roundQty(areaIds.reduce((n, id) => n + t('am', id), 0) + t('am', 'delivered'));
      const pmT = roundQty(areaIds.reduce((n, id) => n + t('pm', id), 0));
      const sales = t('pm', 'sales');
      if (amT > 0) amCounted = true;
      if (pmT + sales > 0) pmCounted = true;
      rows.push({ b, amT, pmT, sales });
    }
    const complete = amCounted && pmCounted;
    for (const { b, amT, pmT, sales } of rows) {
      if (!inScope(b)) continue;
      const p = perBeer.get(b.id);
      soldToday = roundQty(soldToday + sales);
      p.sold = roundQty(p.sold + sales);
      if (complete) {
        p.used = roundQty(p.used + amT - pmT);
        p.variance = roundQty(p.variance + amT - pmT - sales);
      }
    }
    dayRows.push({ day, amCounted, pmCounted, sold: soldToday, complete });

    const gaps = [];
    if (!amCounted) gaps.push('AM');
    if (!pmCounted && day < today) gaps.push('PM');
    if (gaps.length) missing.push({ day, gaps: gaps.join(' and ') });
  }

  const list = [...perBeer.values()];
  const totals = list.reduce(
    (acc, p) => ({ sold: roundQty(acc.sold + p.sold), variance: roundQty(acc.variance + p.variance) }),
    { sold: 0, variance: 0 },
  );
  return {
    dayRows,
    beers: list,
    missing,
    totals,
    completeDays: dayRows.filter((d) => d.complete).length,
    days,
    from: dayList[0],
    to: dayList[dayList.length - 1],
  };
}

/** Groups day rows so a long window still fits the chart. Each group's label is its first day. */
export function bucketDayRows(dayRows, maxBars = 10) {
  const size = Math.max(1, Math.ceil(dayRows.length / maxBars));
  if (size === 1) return dayRows;
  const out = [];
  for (let i = 0; i < dayRows.length; i += size) {
    const chunk = dayRows.slice(i, i + size);
    out.push({
      day: chunk[0].day,
      sold: roundQty(chunk.reduce((n, d) => n + d.sold, 0)),
      complete: chunk.every((d) => d.complete),
      label: dayFromString(chunk[0].day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
    });
  }
  return out;
}

/** Top beers by bottles sold, with everything else grouped as "Other". */
export function bestSellers(beers, top = 5) {
  const sorted = beers.filter((b) => b.sold > 0).sort((a, b) => b.sold - a.sold);
  const shown = sorted.slice(0, top).map((b, i) => ({ label: b.name, value: b.sold, color: chartColors().palette[i] }));
  const rest = roundQty(sorted.slice(top).reduce((n, b) => n + b.sold, 0));
  if (rest > 0) shown.push({ label: 'Other', value: rest, color: chartColors().other });
  return shown;
}

/** Biggest variances first (up to `max`), so the most important ones are at the top. */
export function biggestVariances(beers, max = 8) {
  return beers
    .filter((b) => b.used > 0 || b.sold > 0)
    .sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance))
    .slice(0, max);
}

function el(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const c of children) if (c) node.append(c);
  return node;
}

function htmlEl(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style') node.setAttribute('style', v);
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

/** Donut chart with a legend underneath. */
export function pieChart(slices) {
  const total = slices.reduce((n, s) => n + s.value, 0);
  if (!total) return htmlEl('p', { class: 'muted small', text: 'No sales entered in this window yet.' });

  const size = 200;
  const r = 84;
  const inner = 50;
  const c = size / 2;
  const svg = el('svg', { viewBox: `0 0 ${size} ${size}`, class: 'chart pie', role: 'img', 'aria-label': 'Best sellers pie chart' });
  let angle = -Math.PI / 2;
  for (const s of slices) {
    const sweep = (s.value / total) * Math.PI * 2;
    const end = angle + sweep;
    if (slices.length === 1) {
      svg.append(el('circle', { cx: c, cy: c, r, fill: s.color }));
    } else {
      const large = sweep > Math.PI ? 1 : 0;
      const d = [
        `M ${c + r * Math.cos(angle)} ${c + r * Math.sin(angle)}`,
        `A ${r} ${r} 0 ${large} 1 ${c + r * Math.cos(end)} ${c + r * Math.sin(end)}`,
        `L ${c + inner * Math.cos(end)} ${c + inner * Math.sin(end)}`,
        `A ${inner} ${inner} 0 ${large} 0 ${c + inner * Math.cos(angle)} ${c + inner * Math.sin(angle)}`,
        'Z',
      ].join(' ');
      svg.append(el('path', { d, fill: s.color, stroke: chartColors().gap, 'stroke-width': 2 }));
    }
    angle = end;
  }
  svg.append(
    el('text', { x: c, y: c - 2, 'text-anchor': 'middle', class: 'chart-big' }, document.createTextNode(String(total))),
    el('text', { x: c, y: c + 16, 'text-anchor': 'middle', class: 'chart-small' }, document.createTextNode('bottles sold')),
  );

  const legend = htmlEl('ul', { class: 'legend' }, ...slices.map((s) => htmlEl('li', {},
    htmlEl('span', { class: 'swatch', style: `background:${s.color}` }),
    htmlEl('span', { class: 'legend-name', text: s.label }),
    htmlEl('span', { class: 'mono muted', text: `${s.value} · ${Math.round((s.value / total) * 100)}%` }))));
  return htmlEl('div', { class: 'pie-wrap' }, svg, legend);
}

/** Diverging bars: right (red) = more used than sold, left (green) = less. */
export function varianceBars(beers) {
  if (!beers.length) return htmlEl('p', { class: 'muted small', text: 'Needs both AM and PM counts on at least one day.' });
  const max = Math.max(1, ...beers.map((b) => Math.abs(b.variance)));
  return htmlEl('div', { class: 'var-chart' }, ...beers.map((b) => {
    const pct = (Math.abs(b.variance) / max) * 50;
    const sign = b.variance > 0 ? '+' : '';
    const bar = htmlEl('div', { class: 'var-track' },
      htmlEl('div', { class: 'var-center' }),
      htmlEl('div', {
        class: `var-bar ${b.variance > 0 ? 'over' : 'under'}`,
        style: b.variance > 0 ? `left:50%;width:${pct}%` : `right:50%;width:${pct}%`,
      }));
    return htmlEl('div', { class: 'var-row' },
      htmlEl('div', { class: 'var-head' },
        htmlEl('span', { class: 'var-name', text: b.name }),
        htmlEl('span', { class: `mono var-value ${b.variance > 0 ? 'over' : b.variance < 0 ? 'under' : ''}`, text: `${sign}${b.variance}` })),
      bar);
  }));
}

/** Bottles sold per day as horizontal bars, one row per day (the same layout as the variance list). */
/** Bottles sold per day as vertical columns: days along the bottom, sales up the side. Full card width. */
export function dailyBars(dayRows) {
  const w = 900;
  const h = 380;
  const top = 24;
  const base = h - 44;
  const max = Math.max(1, ...dayRows.map((d) => d.sold));
  const slot = w / dayRows.length;
  const bw = Math.min(slot * 0.3, 14); // narrow, like the variance bars; empty days keep their slot
  const svg = el('svg', { viewBox: `0 0 ${w} ${h}`, class: 'chart day-bars', role: 'img', 'aria-label': 'Bottles sold each day' });
  svg.append(el('line', { x1: 0, x2: w, y1: base, y2: base, class: 'day-axis' }));
  dayRows.forEach((d, i) => {
    const x = i * slot + (slot - bw) / 2;
    const barH = (d.sold / max) * (base - top);
    const y = base - barH;
    if (d.sold > 0) {
      svg.append(el('rect', { x, y, width: bw, height: Math.max(barH, 1), rx: 2, class: `day-col ${d.complete ? 'done' : 'partial'}` }));
      svg.append(el('text', { x: x + bw / 2, y: y - 6, 'text-anchor': 'middle', class: 'chart-small day-value' }, document.createTextNode(String(d.sold))));
    }
    // Single days: weekday above the date. Grouped windows already carry a date range label.
    const date = d.label ?? dayFromString(d.day).toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' });
    if (d.label) {
      svg.append(el('text', { x: x + bw / 2, y: base + 18, 'text-anchor': 'middle', class: 'chart-small' }, document.createTextNode(date)));
    } else {
      const weekday = dayFromString(d.day).toLocaleDateString('en-US', { weekday: 'short' });
      svg.append(el('text', { x: x + bw / 2, y: base + 16, 'text-anchor': 'middle', class: 'chart-small' }, document.createTextNode(weekday)));
      svg.append(el('text', { x: x + bw / 2, y: base + 32, 'text-anchor': 'middle', class: 'chart-small' }, document.createTextNode(date)));
    }
  });
  return svg;
}

/**
 * What is on hand for each product, from the most recent count (PM if there is one, otherwise AM).
 * Keg Room and Bar are added together. Looks back up to `lookBack` days.
 */
export function onHand(store, beers, today = localDay(), lookBack = 60) {
  const areaIds = store.allAreaIds();
  const countAt = (day, session, b) => roundQty(areaIds.reduce((n, id) => n + tallyTotal(store.tally(day, session, id, b.id), b.section, b.bottleMl), 0));
  for (const session of ['pm', 'am']) {
    for (let i = 0; i < lookBack; i++) {
      const day = addDays(today, -i);
      if (beers.some((b) => countAt(day, session, b) > 0)) {
        return { asOf: day, session, rows: beers.map((b) => ({ b, onHand: countAt(day, session, b) })) };
      }
    }
  }
  return { asOf: null, session: null, rows: [] };
}
