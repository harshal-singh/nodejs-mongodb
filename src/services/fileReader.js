// @ts-check
//
// Streaming reader for .csv and .xlsx uploads. readRows() is an async generator that yields one
// row at a time as { lower-cased header: cell text }, so memory use stays bounded regardless of
// file size, and it fails fast when required columns are missing.

const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse'); // streaming parser (not the "/sync" build)
const ExcelJS = require('exceljs');

/** @typedef {import('./cleaners').RawRow} RawRow */

// Columns the import cannot work without. A file missing any of them fails immediately
// instead of having every row rejected individually.
const REQUIRED_HEADERS = [
  'firstname',
  'usertype',
  'policy_number',
  'category_name',
  'company_name',
  'policy_start_date',
  'policy_end_date',
];

/**
 * Lower-case and trim a header so files that differ in case or spacing
 * ("Policy_Number ", "EMAIL") map to a single spelling.
 * @param {unknown} header
 * @returns {string}
 */
const normaliseHeader = (header) => String(header ?? '').trim().toLowerCase();

/**
 * Throw if a required column is missing.
 * @param {string[]} headers already normalised
 */
function assertRequiredHeaders(headers) {
  const missing = REQUIRED_HEADERS.filter((h) => !headers.includes(h));
  if (missing.length > 0) {
    throw new Error(`File is missing required column(s): ${missing.join(', ')}`);
  }
}

/**
 * Stream a CSV file as row objects.
 * @param {string} filePath
 * @returns {AsyncGenerator<RawRow>}
 */
async function* readCsv(filePath) {
  const input = fs.createReadStream(filePath);

  const parser = input.pipe(
    parse({
      // A function form of `columns` normalises and validates the header before any row is parsed.
      /** @param {string[]} header */
      columns: (header) => {
        const headers = header.map(normaliseHeader);
        assertRequiredHeaders(headers);
        return headers;
      },
      bom: true, // strip the UTF-8 byte order mark that Excel writes
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true, // tolerate rows with too few or too many cells
    })
  );

  // pipe() does not forward source errors (for example a missing file) to the parser;
  // without this the loop below could wait forever.
  input.on('error', (err) => parser.destroy(err));

  for await (const record of parser) {
    yield record;
  }
}

/**
 * Flatten an Excel cell (number, date, formula, hyperlink, rich text) into plain text.
 * @param {unknown} value
 * @returns {string}
 */
function cellToString(value) {
  if (value === null || value === undefined) return '';
  // Excel dates arrive as Date objects; format as YYYY-MM-DD to match CSV input.
  if (value instanceof Date) return value.toISOString().slice(0, 10);

  if (typeof value === 'object') {
    if ('result' in value) return cellToString(value.result); // formula: use the computed value
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((/** @type {{text: string}} */ part) => part.text).join('');
    }
    if ('text' in value) return String(value.text); // hyperlink: visible text
    return ''; // error cells and other unsupported types
  }
  return String(value);
}

/**
 * Stream the first worksheet of an XLSX file as row objects.
 * @param {string} filePath
 * @returns {AsyncGenerator<RawRow>}
 */
async function* readXlsx(filePath) {
  // `styles: 'cache'` is required for date-formatted cells to be recognised as dates.
  const workbook = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    sharedStrings: 'cache',
    styles: 'cache',
    hyperlinks: 'ignore',
    worksheets: 'emit',
    entries: 'ignore',
  });

  for await (const sheet of workbook) {
    /** @type {string[] | undefined} */
    let headers;

    for await (const row of sheet) {
      // row.values is 1-based (index 0 is unused), hence the i + 1 offset.
      const values = /** @type {unknown[]} */ (row.values);
      const width = headers ? headers.length : values.length - 1;
      const cells = Array.from({ length: width }, (_, i) => cellToString(values[i + 1]));

      if (!headers) {
        headers = cells.map(normaliseHeader);
        assertRequiredHeaders(headers);
        continue;
      }

      if (cells.every((c) => c.trim() === '')) continue;

      /** @type {RawRow} */
      const record = {};
      headers.forEach((h, i) => {
        if (h) record[h] = (cells[i] ?? '').trim();
      });
      yield record;
    }

    return; // only the first worksheet is read
  }
}

/**
 * Read rows from a CSV or XLSX file, yielding one object per data row.
 * @param {string} filePath      where the file is on disk
 * @param {string} [originalName] the uploaded name; its extension selects the parser, because
 *   uploads are stored under random names without extensions
 * @returns {AsyncGenerator<RawRow>}
 */
async function* readRows(filePath, originalName = filePath) {
  const ext = path.extname(originalName).toLowerCase();

  if (ext === '.csv') {
    yield* readCsv(filePath);
  } else if (ext === '.xlsx') {
    yield* readXlsx(filePath);
  } else {
    throw new Error(`Unsupported file type "${ext}". Please upload a .csv or .xlsx file.`);
  }
}

module.exports = { readRows, REQUIRED_HEADERS };
