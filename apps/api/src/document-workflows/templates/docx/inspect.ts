// Проверка .docx до любого разбора: формат, архив, макросы, внешние связи.
//
// Два режима. Шаблон загружает администратор, и из него потом делаются
// договоры для клиентов — поэтому макросы и ссылки на внешние файлы в нём
// не принимаются вовсе (attachedTemplate на чужой сервер — классический способ
// подтянуть в документ чужое содержимое). Проверяемый экземпляр присылает
// клиент: отказаться его сверять было бы хуже, поэтому те же находки только
// помечаются и показываются человеку.

import { attr, childElements, parseXml, readXmlPart } from './xml.js';
import { docxError, readZipEntries, type ZipEntry } from './zip.js';

export type DocxPurpose = 'template' | 'check';

export const DOCX_SIZE_LIMITS: Readonly<Record<DocxPurpose, number>> = {
  template: 10 * 1024 * 1024,
  check: 50 * 1024 * 1024,
};

export interface DocxInspection {
  readonly entries: ReadonlyMap<string, ZipEntry>;
  readonly mainPart: string;
  readonly headerParts: readonly string[];
  readonly footerParts: readonly string[];
  /** Сноски внизу страницы и концевые сноски (word/footnotes.xml, word/endnotes.xml). */
  readonly footnotesPart: string | null;
  readonly endnotesPart: string | null;
  readonly commentsPart: string | null;
  readonly macros: boolean;
  /** Внешние связи, кроме обычных гиперссылок: «тип: адрес». */
  readonly externalTargets: readonly string[];
}

export type FileFormat = 'zip' | 'ole' | 'pdf' | 'rtf' | 'unknown';

/** Формат по первым байтам: расширению файла верить нельзя. */
export function detectFormat(buf: Buffer): FileFormat {
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return 'zip';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'ole';
  const head = buf.subarray(0, 1024).toString('latin1');
  if (head.includes('%PDF-')) return 'pdf';
  if (head.startsWith('{\\rtf')) return 'rtf';
  return 'unknown';
}

export const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const MAIN_TYPES = new Set([`${CT}document.main+xml`, `${CT}template.main+xml`,
  'application/vnd.ms-word.document.macroEnabled.main+xml', 'application/vnd.ms-word.template.macroEnabledTemplate.main+xml']);

interface ContentTypes { overrides: ReadonlyMap<string, string>; all: readonly string[] }

function contentTypes(buf: Buffer, entries: ReadonlyMap<string, ZipEntry>): ContentTypes {
  const entry = entries.get('[content_types].xml');
  if (!entry) throw docxError('no_document');
  const root = parseXml(readXmlPart(buf, entry)).documentElement;
  if (!root) throw docxError('damaged');
  const overrides = new Map<string, string>();
  const all: string[] = [];
  for (const el of childElements(root)) {
    const type = attr(el, 'ContentType') ?? '';
    all.push(type);
    const part = attr(el, 'PartName');
    if (el.localName === 'Override' && part) overrides.set(part.replace(/^\//, '').toLowerCase(), type);
  }
  return { overrides, all };
}

function partsOfType(types: ContentTypes, entries: ReadonlyMap<string, ZipEntry>, type: string): string[] {
  return [...types.overrides].filter(([part, t]) => t === type && entries.has(part)).map(([part]) => part).sort();
}

/** Макросы: проект VBA, ActiveX или «macroEnabled» в типах частей. */
function hasMacros(entries: ReadonlyMap<string, ZipEntry>, types: ContentTypes): boolean {
  const byName = [...entries.keys()].some((n) => /(^|\/)vbaproject\.bin$|(^|\/)vbadata\.xml$|^word\/activex\//.test(n));
  return byName || types.all.some((t) => /macroEnabled|vbaProject|activeX/i.test(t));
}

/**
 * Внешние связи из всех *.rels. Гиперссылки http/https/mailto — обычный текст
 * договора; всё остальное (attachedTemplate, внешние картинки, OLE, frame)
 * при открытии документа тянет содержимое со стороны.
 */
function externalTargets(buf: Buffer, entries: ReadonlyMap<string, ZipEntry>): string[] {
  const found: string[] = [];
  for (const [name, entry] of entries) {
    if (!name.endsWith('.rels')) continue;
    const root = parseXml(readXmlPart(buf, entry)).documentElement;
    if (!root) throw docxError('damaged');
    for (const rel of childElements(root, 'Relationship')) {
      if (attr(rel, 'TargetMode')?.toLowerCase() !== 'external') continue;
      const type = (attr(rel, 'Type') ?? '').split('/').pop() ?? '';
      const target = (attr(rel, 'Target') ?? '').slice(0, 200);
      if (type === 'hyperlink' && /^(https?:|mailto:)/i.test(target)) continue;
      found.push(`${type || 'связь'}: ${target}`);
    }
  }
  return found;
}

function rejectOtherFormats(buf: Buffer, purpose: DocxPurpose): void {
  if (buf.length > DOCX_SIZE_LIMITS[purpose]) {
    throw docxError('too_big', `Предел — ${DOCX_SIZE_LIMITS[purpose] / 1024 / 1024} МБ.`);
  }
  const format = detectFormat(buf);
  if (format === 'ole') throw docxError('ole');
  if (format === 'pdf') throw docxError('pdf');
  if (format === 'rtf') throw docxError('rtf');
  if (format !== 'zip') throw docxError('not_zip');
}

/**
 * Проверить .docx. Бросает DocxError с человеческим сообщением. Для шаблона
 * дополнительно проверяет все XML-части: их разбирает движок шаблонов.
 */
export function inspectDocx(buf: Buffer, purpose: DocxPurpose): DocxInspection {
  rejectOtherFormats(buf, purpose);
  const entries = new Map(readZipEntries(buf).map((e) => [e.name.toLowerCase(), e]));
  const mimetype = entries.get('mimetype');
  if (mimetype && buf.subarray(mimetype.dataStart, mimetype.dataStart + 60).toString('latin1').includes('opendocument')) {
    throw docxError('odt');
  }
  const types = contentTypes(buf, entries);
  const mainPart = [...types.overrides].find(([part, t]) => MAIN_TYPES.has(t) && entries.has(part))?.[0];
  if (!mainPart) throw docxError('no_document');
  const macros = hasMacros(entries, types);
  if (macros && purpose === 'template') throw docxError('macros');
  const external = externalTargets(buf, entries);
  if (external.length && purpose === 'template') throw docxError('external', `Найдено: ${external[0]}.`);
  if (purpose === 'template') {
    for (const [name, entry] of entries) if (name.endsWith('.xml')) readXmlPart(buf, entry);
  }
  return {
    entries, mainPart, macros, externalTargets: external,
    headerParts: partsOfType(types, entries, `${CT}header+xml`),
    footerParts: partsOfType(types, entries, `${CT}footer+xml`),
    footnotesPart: partsOfType(types, entries, `${CT}footnotes+xml`)[0] ?? null,
    endnotesPart: partsOfType(types, entries, `${CT}endnotes+xml`)[0] ?? null,
    commentsPart: partsOfType(types, entries, `${CT}comments+xml`)[0] ?? null,
  };
}
