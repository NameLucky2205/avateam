// Офисный файл остаётся на сервере. Клиент получает только строки, без HTML,
// адресов связей, исполняемых формул или содержимого встроенных объектов.
import type { Element } from '@xmldom/xmldom';
import { attr, childElements, descendants, parseXml, readXmlPart } from '../document-workflows/templates/docx/xml.js';
import { readZipEntries, ZIP_LIMITS } from '../document-workflows/templates/docx/zip.js';
import { fileStream } from './storage.js';

const FILE_LIMIT = 8 * 1024 * 1024;
const PART_LIMIT = 2 * 1024 * 1024;
const TEXT_LIMIT = 64_000;
const ROW_LIMIT = 100;
const COLUMN_LIMIT = 24;
const CELL_LIMIT = 512;

type Preview =
  | { kind: 'docx'; text: string; truncated: boolean }
  | { kind: 'xlsx'; sheet: string; rows: { number: number; cells: string[] }[]; truncated: boolean };

function notAvailable(): never {
  throw Object.assign(new Error('Не удалось безопасно прочитать файл. Скачайте его, чтобы открыть.'), { status: 422 });
}

function tooBig(): never {
  throw Object.assign(new Error('Файл слишком большой для просмотра. Скачайте его, чтобы открыть.'), { status: 413 });
}

function readParts(buf: Buffer) {
  const entries = readZipEntries(buf, { ...ZIP_LIMITS, maxEntries: 512, maxTotalUncompressed: 24 * 1024 * 1024 });
  if (entries.some(e => /(?:^|\/)(?:vbaProject\.bin|macrosheets\/)/i.test(e.name))) notAvailable();
  const byName = new Map(entries.map(e => [e.name, e]));
  let budget = 4 * 1024 * 1024;
  return (name: string): Element => {
    const entry = byName.get(name);
    if (!entry) notAvailable();
    budget -= entry.uncompressedSize;
    if (budget < 0 || entry.uncompressedSize > PART_LIMIT) tooBig();
    const xml = readXmlPart(buf, entry);
    // Лимит узлов до построения DOM и ограничение глубины до обхода дочерних узлов.
    let tags = 0;
    for (let i = xml.indexOf('<'); i !== -1; i = xml.indexOf('<', i + 1)) {
      if (++tags > 40_000) tooBig();
    }
    const root = parseXml(xml).documentElement;
    if (!root) notAvailable();
    let level = [root];
    for (let depth = 1; level.length; depth++) {
      if (depth > 64) tooBig();
      level = level.flatMap(node => childElements(node));
    }
    return root;
  };
}

function wordText(root: Element): Preview {
  const parts: string[] = [];
  let length = 0;
  function collect(el: Element): void {
    if (length > TEXT_LIMIT || ['del', 'moveFrom', 'instrText'].includes(el.localName ?? '')) return;
    if (el.localName === 't') {
      const content = el.textContent ?? '';
      parts.push(content);
      length += content.length;
      return;
    }
    for (const child of childElements(el)) collect(child);
    if (el.localName === 'tab' || el.localName === 'tc') { parts.push('\t'); length++; }
    if (el.localName === 'p' || el.localName === 'br') { parts.push('\n'); length++; }
  }
  collect(root);
  return { kind: 'docx', text: parts.join('').slice(0, TEXT_LIMIT).trim(), truncated: length > TEXT_LIMIT };
}

function stringValue(node: Element): string {
  return descendants(node, 't').map(t => t.textContent ?? '').join('');
}

function columnIndex(ref: string): number {
  const letters = /^([A-Z]{1,3})\d+$/.exec(ref)?.[1];
  if (!letters) notAvailable();
  let column = 0;
  for (const c of letters) column = column * 26 + c.charCodeAt(0) - 64;
  return column - 1;
}

// Показываем первый видимый лист. Обходим только табличные данные, никогда
// не разрешаем произвольный путь из relationships и не вычисляем формулы.
function workbook(read: (path: string) => Element): Preview {
  const sheets = descendants(read('xl/workbook.xml'), 'sheet').filter(s => (attr(s, 'state') ?? 'visible') === 'visible');
  const first = sheets[0];
  if (!first) notAvailable();
  const id = attr(first, 'id');
  const rel = descendants(read('xl/_rels/workbook.xml.rels'), 'Relationship')
    .find(r => id && attr(r, 'Id') === id && (attr(r, 'TargetMode') ?? 'Internal') === 'Internal');
  const path = rel && attr(rel, 'Target')?.replace(/^\/xl\//, '');
  if (!path || !/^worksheets\/[A-Za-z0-9_-]+\.xml$/.test(path)) notAvailable();
  const sheet = read('xl/' + path);
  const hidden = new Set<number>();
  for (const cols of childElements(sheet, 'cols')) {
    for (const col of childElements(cols, 'col')) {
      if (!/^(1|true)$/i.test(attr(col, 'hidden') ?? '')) continue;
      const firstIndex = Number(attr(col, 'min'));
      const lastIndex = Number(attr(col, 'max'));
      if (!Number.isSafeInteger(firstIndex) || firstIndex < 1 || !Number.isSafeInteger(lastIndex)
        || lastIndex < firstIndex) notAvailable();
      for (let i = firstIndex - 1; i < Math.min(lastIndex, COLUMN_LIMIT); i++) hidden.add(i);
    }
  }
  const data = childElements(sheet, 'sheetData')[0];
  if (!data) notAvailable();

  let shared: string[] | undefined;
  let truncated = sheets.length > 1;
  let remaining = TEXT_LIMIT;
  const rows: { number: number; cells: string[] }[] = [];
  for (const row of childElements(data, 'row')) {
    if (/^(1|true)$/.test(attr(row, 'hidden') ?? '')) continue;
    if (rows.length >= ROW_LIMIT || !remaining) { truncated = true; break; }
    const cells: string[] = [];
    let next = 0;
    for (const cell of childElements(row, 'c')) {
      const ref = attr(cell, 'r');
      const index = ref ? columnIndex(ref) : next;
      next = index + 1;
      if (hidden.has(index)) continue;
      if (index >= COLUMN_LIMIT) { truncated = true; continue; }
      const type = attr(cell, 't');
      let value = childElements(cell, 'v')[0]?.textContent ?? '';
      if (type === 's') {
        shared ??= childElements(read('xl/sharedStrings.xml'), 'si').map(stringValue);
        value = /^\d+$/.test(value) ? shared[Number(value)] ?? '' : '';
      } else if (type === 'inlineStr') {
        value = stringValue(cell);
      } else if (type === 'b') {
        value = value === '1' ? 'Да' : 'Нет';
      }
      while (cells.length < index) cells.push('');
      const limit = Math.min(remaining, CELL_LIMIT);
      if (value.length > limit) truncated = true;
      cells[index] = value.slice(0, limit);
      remaining -= Math.min(value.length, limit);
    }
    const num = Number(attr(row, 'r'));
    rows.push({ number: Number.isSafeInteger(num) && num > 0 ? num : rows.length + 1, cells });
  }
  return { kind: 'xlsx', sheet: (attr(first, 'name') ?? 'Лист 1').slice(0, 100), rows, truncated };
}

export function previewOffice(buf: Buffer, filename: string, mimeType: string | null): Preview {
  if (buf.length > FILE_LIMIT) tooBig();
  try {
    const read = readParts(buf);
    if (/\.docx$/i.test(filename) || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      return wordText(read('word/document.xml'));
    }
    if (/\.xlsx$/i.test(filename) || mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
      return workbook(read);
    }
    notAvailable();
  } catch (e) {
    if ((e as { status?: number }).status === 413) tooBig();
    notAvailable();
  }
}

export async function previewStoredOffice(file: {
  storageKey: string; filename: string; mimeType: string | null; size: number;
}): Promise<Preview> {
  if (file.size > FILE_LIMIT) tooBig();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of fileStream(file.storageKey)) {
      const bytes = Buffer.from(chunk);
      total += bytes.length;
      if (total > FILE_LIMIT) tooBig();
      chunks.push(bytes);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw Object.assign(new Error('Содержимое файла недоступно'), { status: 410 });
    }
    throw err;
  }
  return previewOffice(Buffer.concat(chunks), file.filename, file.mimeType);
}
