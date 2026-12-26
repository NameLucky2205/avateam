// Генерация XLSX (OOXML поверх встроенного buildZip) и безопасного CSV с BOM
// и защитой от формульных инъекций для выгрузки «Разработки» (GitLab #347).

import { buildZip, type ZipFile } from '../files/zip-write.js';
import { toCsv } from '../import-export.js';
import { CSV_DELIMITER } from '../record-csv.js';

export type CellValue = string | number | boolean | null | undefined;

export interface ExportSheet {
  name: string;
  headers: string[];
  rows: CellValue[][];
}

const UTF8_BOM = '\uFEFF';
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const INVALID_XML_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F]/g;

/**
 * Защита от CSV/Excel formula injection: текстовые ячейки, начинающиеся с
 * '=', '+', '-', '@', табуляции или CR, предваряются апострофом.
 */
export function sanitizeFormulaCell(value: string): string {
  if (!value) return '';
  return FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
}

/** Привести произвольное значение ячейки к безопасному тексту (для CSV и текстовых ячеек). */
export function formatCsvCell(value: CellValue): string {
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'да' : 'нет';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return sanitizeFormulaCell(String(value).replace('.', ','));
  }
  return sanitizeFormulaCell(String(value));
}

function escapeXml(text: string): string {
  return text
    .replace(INVALID_XML_CHARS_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Санитизировать имя листа Excel: без спецсимволов [ ] : * ? / \, ≤ 31 символа, уникальное. */
export function sanitizeSheetName(raw: string, used: Set<string>): string {
  const cleaned = raw.replace(/[\\/?*[\]:]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Лист';
  const base = cleaned.slice(0, 31).trim() || 'Лист';
  if (!used.has(base.toLowerCase())) {
    used.add(base.toLowerCase());
    return base;
  }
  for (let i = 2; i < 1000; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${base.slice(0, Math.max(1, 31 - suffix.length)).trim()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) {
      used.add(candidate.toLowerCase());
      return candidate;
    }
  }
  const fallback = `Лист_${used.size + 1}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

/** Номер колонки (0-based) → буквенная координата Excel (A, B, …, Z, AA, AB…). */
function colRef(index: number): string {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

function cellXml(ref: string, value: CellValue, isHeader: boolean): string {
  const styleAttr = isHeader ? ' s="1"' : '';
  if (value == null || value === '') return '';
  if (!isHeader && typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}" t="n"${styleAttr}><v>${value}</v></c>`;
  }
  const text = typeof value === 'boolean'
    ? (value ? 'да' : 'нет')
    : sanitizeFormulaCell(String(value));
  return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
}

function buildWorksheetXml(sheet: ExportSheet): string {
  const colCount = Math.max(sheet.headers.length, ...sheet.rows.map((r) => r.length), 1);
  const widths = Array.from({ length: colCount }, (_, i) => Math.max(10, (sheet.headers[i]?.length ?? 8) + 4));

  const rowXmls: string[] = [];
  const headerCells = sheet.headers.map((h, ci) => cellXml(`${colRef(ci)}1`, h, true)).filter(Boolean).join('');
  rowXmls.push(`<row r="1">${headerCells}</row>`);

  for (let ri = 0; ri < sheet.rows.length; ri += 1) {
    const row = sheet.rows[ri]!;
    const cells: string[] = [];
    for (let ci = 0; ci < row.length; ci += 1) {
      const val = row[ci];
      if (val == null || val === '') continue;
      const len = String(val).length;
      if (len + 3 > widths[ci]!) widths[ci] = Math.min(50, len + 3);
      cells.push(cellXml(`${colRef(ci)}${ri + 2}`, val, false));
    }
    rowXmls.push(`<row r="${ri + 2}">${cells.join('')}</row>`);
  }

  const colsXml = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(50, Math.max(10, w))}" customWidth="1"/>`)
    .join('');

  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<cols>${colsXml}</cols>`
    + `<sheetData>${rowXmls.join('')}</sheetData>`
    + '</worksheet>';
}

const STYLES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  + '<fonts count="2">'
  + '<font><sz val="11"/><name val="Calibri"/></font>'
  + '<font><b/><sz val="11"/><name val="Calibri"/></font>'
  + '</fonts>'
  + '<fills count="3">'
  + '<fill><patternFill patternType="none"/></fill>'
  + '<fill><patternFill patternType="gray125"/></fill>'
  + '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F4F7"/><bgColor indexed="64"/></patternFill></fill>'
  + '</fills>'
  + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
  + '<cellXfs count="2">'
  + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>'
  + '</cellXfs>'
  + '</styleSheet>';

const ROOT_RELS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
  + '</Relationships>';

/** Собрать валидный многолистовой XLSX (OOXML) в Buffer. */
export function buildXlsx(rawSheets: readonly ExportSheet[]): Buffer {
  const sheets = rawSheets.length > 0 ? rawSheets : [{ name: 'Лист 1', headers: [], rows: [] }];
  const used = new Set<string>();
  const named = sheets.map((s) => ({ ...s, safeName: sanitizeSheetName(s.name, used) }));

  const sheetOverrides = named
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');
  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + sheetOverrides
    + '</Types>';

  const sheetsXml = named
    .map((s, i) => `<sheet name="${escapeXml(s.safeName)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<sheets>${sheetsXml}</sheets>`
    + '</workbook>';

  const wbRels = named
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .concat(`<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`)
    .join('');
  const workbookRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + wbRels
    + '</Relationships>';

  const files: ZipFile[] = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(ROOT_RELS_XML, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
    ...named.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(buildWorksheetXml(s), 'utf8'),
    })),
  ];

  return buildZip(files);
}

/** Собрать UTF-8 BOM CSV с разделителем «;» и защитой от формульных инъекций. */
export function buildSafeCsv(
  sheets: readonly ExportSheet[],
  opts: { withSectionHeaders?: boolean } = {},
): string {
  const showSections = opts.withSectionHeaders ?? sheets.length > 1;
  const parts: string[] = [];
  for (const sheet of sheets) {
    const matrix: string[][] = [];
    if (showSections) matrix.push([`=== ${sanitizeFormulaCell(sheet.name)} ===`]);
    matrix.push(sheet.headers.map((h) => sanitizeFormulaCell(h)));
    for (const row of sheet.rows) {
      matrix.push(row.map((cell) => formatCsvCell(cell)));
    }
    parts.push(toCsv(matrix, CSV_DELIMITER));
  }
  return UTF8_BOM + parts.join('\r\n\r\n');
}

/** Безопасное имя файла выгрузки. */
export function exportDownloadFilename(base: string, ext: 'xlsx' | 'csv'): string {
  const clean = base
    .replace(/[\\/:*?"<>|\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'export';
  return `${clean}.${ext}`;
}
