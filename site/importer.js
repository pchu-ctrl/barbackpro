// Reads a list of beer names from a spreadsheet: one column, one name per row, no header.
// Supported: Excel (.xlsx), CSV (.csv) and plain text (.txt, one name per line).
// For Excel, the first sheet is used. SheetJS is loaded only when an .xlsx is chosen.
import { MAX_BEER_NAME } from './config.js';

const HEADER_WORDS = new Set([
  'beer', 'beers', 'beer name', 'beer names', 'name', 'names', 'brand', 'brands',
  'product', 'products', 'item', 'items', 'description', 'variety', 'beer brand',
]);

export class ImportError extends Error {}

/** Case- and spacing-insensitive form used to spot duplicates. */
export function normalizedName(name) {
  return name.toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

/** What would happen if the names were added to the current list. */
export function planImport(names, existing) {
  const seen = new Set(existing.map(normalizedName));
  const plan = { toAdd: [], duplicates: [] };
  for (const name of names) {
    const key = normalizedName(name);
    if (seen.has(key)) {
      plan.duplicates.push(name);
    } else {
      seen.add(key);
      plan.toAdd.push(name);
    }
  }
  return plan;
}

/** Reads a File and returns the beer names in it, or throws an ImportError with a message to show. */
export async function readBeerNames(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  let cells;
  if (ext === 'xlsx') {
    cells = await readXlsxCells(await file.arrayBuffer());
  } else if (ext === 'csv' || ext === 'txt') {
    cells = parseText(await file.arrayBuffer(), ext === 'csv');
  } else {
    throw new ImportError(`Can't import .${ext || 'unknown'} files. Save the spreadsheet as Excel (.xlsx) or CSV and try again.`);
  }
  return validate(cells);
}

/** Checks the cells: one column, no numbers, no header, not too long. */
export function validate(cells) {
  const filled = cells
    .map((c) => ({ ...c, text: c.text.trim() }))
    .filter((c) => c.text !== '')
    .sort((a, b) => a.row - b.row || a.column - b.column);
  if (!filled.length) throw new ImportError('The file has no beer names in it.');

  const first = filled[0];
  const stray = filled.find((c) => c.column !== first.column);
  if (stray) throw new ImportError(`Row ${stray.row} has data in more than one column. The file should have beer names in one column only, with nothing else.`);

  let lastRow = 0;
  for (const cell of filled) {
    if (cell.row === lastRow) throw new ImportError(`Row ${cell.row} has data in more than one column. The file should have beer names in one column only, with nothing else.`);
    lastRow = cell.row;
    if (cell.isNumber) throw new ImportError(`Row ${cell.row} contains a number (${cell.text}), not a beer name. The file should have beer names only.`);
    if (cell.text.length > MAX_BEER_NAME) throw new ImportError(`The name in row ${cell.row} is longer than ${MAX_BEER_NAME} characters.`);
  }
  if (HEADER_WORDS.has(normalizedName(first.text))) {
    throw new ImportError(`The first row ("${first.text}") looks like a header. Delete the header row so the file has only beer names, then try again.`);
  }
  return filled.map((c) => c.text);
}

// MARK: - CSV and text

function decode(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

const looksNumeric = (s) => {
  const t = s.trim().replace(/,/g, '');
  return t !== '' && Number.isFinite(Number(t));
};

/** Plain text: each line is one name. CSV: quotes are honoured and only the first field is used per row. */
function parseText(buffer, splitColumns) {
  const text = decode(buffer).replace(/^﻿/, '');
  const cells = [];
  if (!splitColumns) {
    text.split(/\r\n|\n|\r/).forEach((line, i) => {
      if (line.trim()) cells.push({ row: i + 1, column: 0, text: line, isNumber: looksNumeric(line) });
    });
    return cells;
  }

  let row = 1;
  let column = 0;
  let field = '';
  let quoted = false;
  let inQuotes = false;
  const endField = () => {
    cells.push({ row, column, text: field, isNumber: !quoted && looksNumeric(field) });
    field = '';
    quoted = false;
    column += 1;
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      inQuotes = true;
      quoted = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      if (field !== '' || column > 0 || quoted) endField();
      row += 1;
      column = 0;
    } else {
      field += ch;
    }
  }
  if (field !== '' || quoted) endField();
  return cells.filter((c) => c.text.trim() !== '' || c.isNumber);
}

// MARK: - Excel

let xlsxLoading = null;

/** Loads the SheetJS script (bundled with the site, not from a CDN) the first time it's needed. */
function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoading) {
    xlsxLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = './xlsx.full.min.js';
      script.onload = () => resolve(window.XLSX);
      script.onerror = () => reject(new ImportError('The spreadsheet reader couldn\'t load. Check the connection and try again.'));
      document.head.append(script);
    });
  }
  return xlsxLoading;
}

async function readXlsxCells(buffer) {
  const XLSX = await loadSheetJS();
  let wb;
  try {
    wb = XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: false });
  } catch {
    throw new ImportError('This file couldn\'t be read. Save it again as Excel (.xlsx) or CSV and try again.');
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet || !sheet['!ref']) return [];
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const cells = [];
  for (let r = range.s.r; r <= range.e.r; r += 1) {
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (!cell || cell.v == null || cell.v === '') continue;
      const text = String(cell.w ?? cell.v).trim();
      if (!text) continue;
      cells.push({ row: r + 1, column: c, text, isNumber: cell.t === 'n' || cell.t === 'b' });
    }
  }
  return cells;
}
