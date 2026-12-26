// Извлечение текста из документа. Без внешних зависимостей: PDF и DOCX
// разбираем сами в объёме, достаточном для поиска дат, типа и предмета.
//
// Почему не библиотека: тянуть pdf-парсер ради нескольких регулярных выражений
// — лишняя зависимость в проде. Если текста извлечь не удалось (скан-картинка),
// возвращаем пустую строку, и разбор честно ничего не найдёт.

import { inflateRawSync } from 'node:zlib';
import { t } from '@avateam/shared';

/*
 * Предел распаковки DOCX — на все части документа вместе.
 *
 * Было: inflateRawSync без предела. Загружаемый файл — недоверенный ввод, а
 * размеру в каталоге архива верить нельзя: zip-бомба (мегабайты нулей,
 * сжатые в килобайты) распаковывалась целиком в память процесса API. Стало:
 * распаковщик получает остаток бюджета как maxOutputLength и сам останавливается
 * на нём; превышение — отказ разбирать файл. Текст настоящего договора — сотни
 * килобайт, 60 МБ хватает с запасом.
 */
export const DOCX_INFLATE_LIMIT = 60 * 1024 * 1024;

const tooLarge = (): Error => Object.assign(new Error('Документ слишком велик для разбора'), { code: 'DOCX_TOO_LARGE' });

/** Распаковать часть архива, не выходя за остаток бюджета. */
function inflatePart(entry: ZipEntry, raw: Buffer, budget: number): Buffer {
  if (entry.method !== 8) {
    if (raw.length > budget) throw tooLarge();
    return raw;
  }
  try {
    return inflateRawSync(raw, { maxOutputLength: budget });
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
    throw error;
  }
}

/**
 * Текст из DOCX: это zip, внутри — word/document.xml.
 *
 * Читаем ЦЕНТРАЛЬНЫЙ КАТАЛОГ архива, а не заголовки записей. Word часто пишет
 * записи потоком, оставляя в локальном заголовке нулевые размеры (они уходят в
 * data descriptor после данных) — при разборе по заголовкам такие файлы
 * молча пропускались: из 683 документов разобралось лишь 77.
 */
export function textFromDocx(buf: Buffer): string {
  const parts: string[] = [];
  let budget = DOCX_INFLATE_LIMIT;
  for (const entry of zipEntries(buf)) {
    if (!entry.name.endsWith('document.xml')) continue;
    const raw = buf.subarray(entry.dataStart, entry.dataStart + entry.compSize);
    let xml: Buffer;
    try {
      xml = inflatePart(entry, raw, budget);
    } catch (error) {
      // Превышение предела — отказ разбирать весь файл; повреждённую часть пропускаем.
      if ((error as { code?: unknown }).code === 'DOCX_TOO_LARGE') throw error;
      continue;
    }
    budget -= xml.length;
    parts.push(xmlToText(xml.toString('utf8')));
  }
  return parts.join('\n');
}

interface ZipEntry { name: string; method: number; compSize: number; dataStart: number }

/** Записи архива из центрального каталога: там размеры всегда достоверны. */
function zipEntries(buf: Buffer): ZipEntry[] {
  const eocd = findEocd(buf);
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let pos = buf.readUInt32LE(eocd + 16);   // смещение центрального каталога

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');

    // Данные начинаются за локальным заголовком: его поля длин читаем на месте.
    if (localOffset + 30 <= buf.length && buf.readUInt32LE(localOffset) === 0x04034b50) {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      entries.push({ name, method, compSize, dataStart: localOffset + 30 + lNameLen + lExtraLen });
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Сигнатура конца центрального каталога — ищем с конца файла. */
function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 65_557);   // максимум: 64 КБ комментария + запись
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

/*
 * Не текст документа: коды полей (w:instrText — «HYPERLINK …», «DATE …») и
 * удалённое в рецензировании (w:delText, w:delInstrText). Раньше они попадали в
 * разбор, и даты из скрытой ссылки или вычеркнутой редакции принимались за
 * условия договора.
 */
const HIDDEN_RUNS = /<w:(instrText|delText|delInstrText)\b[^>]*>[\s\S]*?<\/w:\1>/g;

/** XML Word → текст: абзацы и переводы строк сохраняем. */
function xmlToText(xml: string): string {
  return xml
    .replace(HIDDEN_RUNS, '')
    .replace(/<w:p[ >]/g, '\n<w:p ')
    .replace(/<w:br\s*\/>/g, '\n')
    .replace(/<w:tab\s*\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

/**
 * Текст из PDF через pdf.js. Свой разбор потоков не годится: кириллица в PDF
 * закодирована таблицами шрифта (ToUnicode/CMap), и без них из документа
 * выходят только цифры и латиница — проверено на реальном договоре.
 */
/** Имя ошибки «в PDF больше страниц, чем разрешили прочитать». */
export const PDF_PAGE_LIMIT_ERROR = 'PageLimitException';

export async function textFromPdf(buf: Buffer, options: { maxPages?: number } = {}): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buf),
    useSystemFonts: true,
    isEvalSupported: false,   // не исполняем содержимое документа
    disableFontFace: true,
  }).promise;
  // Предел — до чтения страниц: сверка ждёт ответа синхронно (compare/types.ts).
  if (options.maxPages !== undefined && doc.numPages > options.maxPages) {
    await doc.destroy();
    throw Object.assign(new Error(t('В PDF {v0} страниц — больше {v1}', { v0: doc.numPages, v1: options.maxPages })), { name: PDF_PAGE_LIMIT_ERROR });
  }

  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let line = '';
    for (const item of content.items) {
      const it = item as { str?: string; hasEOL?: boolean };
      if (typeof it.str !== 'string') continue;
      line += it.str;
      if (it.hasEOL) { pages.push(line); line = ''; }
    }
    if (line) pages.push(line);
  }
  await doc.destroy();
  return pages.join('\n');
}

/** Текст документа по имени файла и содержимому. */
export async function extractText(filename: string, buf: Buffer): Promise<string> {
  const lower = filename.toLowerCase();
  try {
    if (lower.endsWith('.docx')) return textFromDocx(buf);
    if (lower.endsWith('.pdf')) return await textFromPdf(buf);
    if (lower.endsWith('.txt') || lower.endsWith('.rtf')) return buf.toString('utf8');
  } catch {
    // Повреждённый или защищённый документ — разбор просто ничего не найдёт,
    // это лучше, чем падение всего переноса из-за одного файла.
    return '';
  }
  return '';
}
