// Чтение zip-архива .docx до того, как его увидит любой разборщик.
//
// Файл приходит от человека, а проверяемый экземпляр договора — вообще от
// клиента. Библиотеки распаковки верят заголовкам: архив-бомба с записью
// «1 КБ», которая распаковывается в гигабайты, или записи, перекрывающие друг
// друга, кладут процесс раньше, чем дело дойдёт до текста. Поэтому центральный
// каталог читаем сами, проверяем всё, что можно проверить без распаковки,
// а распаковываем только нужные части и с жёстким пределом размера.

import { inflateRawSync } from 'node:zlib';

export type DocxErrorCode =
  | 'too_big' | 'not_zip' | 'ole' | 'pdf' | 'rtf' | 'odt' | 'encrypted' | 'zip64' | 'too_many_entries'
  | 'duplicate' | 'bad_path' | 'too_large_unpacked' | 'ratio' | 'method' | 'damaged'
  | 'no_document' | 'macros' | 'external' | 'doctype';

/** Отказ разбирать файл: code — для журнала и тестов, message — человеку. */
export class DocxError extends Error {
  readonly status = 422;
  constructor(readonly code: DocxErrorCode, message: string) {
    super(message);
    this.name = 'DocxError';
  }
}

const RESAVE = 'Откройте его в Word и сохраните заново как «Документ Word (.docx)».';
const MESSAGES: Record<DocxErrorCode, string> = {
  too_big: 'Файл слишком большой.',
  not_zip: `Это не файл .docx. ${RESAVE}`,
  ole: 'Это файл .doc или документ под паролем. Снимите пароль и сохраните как .docx.',
  pdf: 'Это PDF, а нужен .docx. Загрузите исходный документ Word.',
  rtf: `Это файл RTF. ${RESAVE}`,
  odt: `Это документ OpenDocument (.odt). ${RESAVE}`,
  encrypted: 'Документ зашифрован. Снимите пароль и сохраните как .docx.',
  zip64: `Файл собран необычным способом (ZIP64). ${RESAVE}`,
  too_many_entries: `В файле больше 1000 частей — Word так не сохраняет. ${RESAVE}`,
  duplicate: `В файле повторяются части с одним именем. ${RESAVE}`,
  bad_path: `В файле есть части с недопустимыми путями. ${RESAVE}`,
  too_large_unpacked: 'В распакованном виде файл слишком большой.',
  ratio: `Файл сжат подозрительно сильно — так документы Word не выглядят. ${RESAVE}`,
  method: `Файл сжат неподдерживаемым способом. ${RESAVE}`,
  damaged: `Файл повреждён. ${RESAVE}`,
  no_document: 'В файле нет основного текста документа Word.',
  macros: 'В шаблоне есть макросы. Сохраните его как обычный «Документ Word (.docx)» без макросов.',
  external: 'Шаблон ссылается на внешний файл. Уберите связь и сохраните документ заново.',
  doctype: `В документе есть объявление DOCTYPE — такие файлы не принимаем из соображений безопасности. ${RESAVE}`,
};

export function docxError(code: DocxErrorCode, detail?: string): DocxError {
  return new DocxError(code, detail ? `${MESSAGES[code]} ${detail}` : MESSAGES[code]);
}

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
  readonly dataStart: number;
}

export interface ZipLimits {
  readonly maxEntries: number;
  readonly maxTotalUncompressed: number;
  readonly maxRatio: number;
  /** Степень сжатия проверяем у записей крупнее этого: у крошечных она бывает любой. */
  readonly ratioMinBytes: number;
}

export const ZIP_LIMITS: ZipLimits = {
  maxEntries: 1000,
  maxTotalUncompressed: 60 * 1024 * 1024,
  maxRatio: 100,
  ratioMinBytes: 100 * 1024,
};

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffff;

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) return i;
  }
  return -1;
}

interface Directory { count: number; offset: number; size: number }

function readDirectory(buf: Buffer, limits: ZipLimits): Directory {
  const eocd = findEocd(buf);
  if (eocd < 0) throw docxError('not_zip');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) throw docxError('zip64');
  const count = buf.readUInt16LE(eocd + 10);
  const size = buf.readUInt32LE(eocd + 12);
  const offset = buf.readUInt32LE(eocd + 16);
  if (count === MAX_U16 || size === MAX_U32 || offset === MAX_U32) throw docxError('zip64');
  if (buf.readUInt16LE(eocd + 4) !== 0 || buf.readUInt16LE(eocd + 6) !== 0 || buf.readUInt16LE(eocd + 8) !== count) {
    throw docxError('damaged');   // многотомный архив
  }
  if (count > limits.maxEntries) throw docxError('too_many_entries');
  if (offset + size > eocd) throw docxError('damaged');
  return { count, offset, size };
}

/** Путь части: только относительный, без «..», обратных слешей и нулевых байтов. */
function safeName(name: string): boolean {
  if (!name || name.startsWith('/') || /[\\\0]/.test(name) || /^[a-z]:/i.test(name)) return false;
  return !name.split('/').some((segment) => segment === '..' || segment === '.');
}

function hasZip64Extra(buf: Buffer, start: number, length: number): boolean {
  for (let p = start; p + 4 <= start + length;) {
    if (buf.readUInt16LE(p) === 0x0001) return true;
    p += 4 + buf.readUInt16LE(p + 2);
  }
  return false;
}

interface RawCentral { entry: ZipEntry; next: number }

function readCentral(buf: Buffer, pos: number, limits: ZipLimits): RawCentral {
  if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== SIG_CENTRAL) throw docxError('damaged');
  const flags = buf.readUInt16LE(pos + 8);
  const method = buf.readUInt16LE(pos + 10);
  const compressedSize = buf.readUInt32LE(pos + 20);
  const uncompressedSize = buf.readUInt32LE(pos + 24);
  const nameLen = buf.readUInt16LE(pos + 28);
  const extraLen = buf.readUInt16LE(pos + 30);
  const commentLen = buf.readUInt16LE(pos + 32);
  const localOffset = buf.readUInt32LE(pos + 42);
  if (pos + 46 + nameLen + extraLen + commentLen > buf.length) throw docxError('damaged');
  if (flags & 0x41 || method === 99) throw docxError('encrypted');
  if ([compressedSize, uncompressedSize, localOffset].includes(MAX_U32)
    || hasZip64Extra(buf, pos + 46 + nameLen, extraLen)) throw docxError('zip64');
  if (method !== 0 && method !== 8) throw docxError('method');
  if (buf.readUInt16LE(pos + 34) !== 0) throw docxError('damaged');
  const nameBytes = buf.subarray(pos + 46, pos + 46 + nameLen);
  const name = nameBytes.toString('utf8');
  if (!safeName(name)) throw docxError('bad_path');
  if (method === 0 && compressedSize !== uncompressedSize) throw docxError('damaged');
  if (uncompressedSize > limits.ratioMinBytes && uncompressedSize / Math.max(compressedSize, 1) > limits.maxRatio) {
    throw docxError('ratio');
  }
  const dataStart = localDataStart(buf, localOffset, nameBytes);
  const entry = { name, method, compressedSize, uncompressedSize, localOffset, dataStart };
  return { entry, next: pos + 46 + nameLen + extraLen + commentLen };
}

/**
 * Начало данных записи. Имя в локальном заголовке обязано совпасть с именем
 * в каталоге: на расхождении строятся атаки, где разные разборщики видят
 * в одном файле разное содержимое.
 */
function localDataStart(buf: Buffer, offset: number, nameBytes: Buffer): number {
  if (offset + 30 > buf.length || buf.readUInt32LE(offset) !== SIG_LOCAL) throw docxError('damaged');
  const nameLen = buf.readUInt16LE(offset + 26);
  const extraLen = buf.readUInt16LE(offset + 28);
  if (!buf.subarray(offset + 30, offset + 30 + nameLen).equals(nameBytes)) throw docxError('damaged');
  return offset + 30 + nameLen + extraLen;
}

/** Записи не должны перекрываться: перекрытие — приём «многослойной» zip-бомбы. */
function checkLayout(entries: readonly ZipEntry[], directoryOffset: number): void {
  const sorted = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  sorted.forEach((entry, i) => {
    const end = entry.dataStart + entry.compressedSize;
    const nextStart = sorted[i + 1]?.localOffset ?? directoryOffset;
    if (end > nextStart) throw docxError('damaged');
  });
}

/** Записи архива из центрального каталога — с проверками, но без распаковки. */
export function readZipEntries(buf: Buffer, limits: ZipLimits = ZIP_LIMITS): ZipEntry[] {
  const dir = readDirectory(buf, limits);
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let pos = dir.offset;
  for (let i = 0; i < dir.count; i++) {
    const { entry, next } = readCentral(buf, pos, limits);
    // Имена частей OOXML сравниваются без учёта регистра: «Word/Document.xml» — та же часть.
    const folded = entry.name.toLowerCase();
    if (seen.has(folded)) throw docxError('duplicate');
    seen.add(folded);
    total += entry.uncompressedSize;
    if (total > limits.maxTotalUncompressed) throw docxError('too_large_unpacked');
    entries.push(entry);
    pos = next;
  }
  if (pos > dir.offset + dir.size) throw docxError('damaged');
  checkLayout(entries, dir.offset);
  return entries;
}

/**
 * Распаковать одну запись. Предел — заявленный размер: запись, которая
 * распаковывается больше, чем про себя сказала, — повреждена или подделана.
 */
export function inflateEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const raw = buf.subarray(entry.dataStart, entry.dataStart + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(raw);
  let out: Buffer;
  try {
    out = inflateRawSync(raw, { maxOutputLength: Math.max(entry.uncompressedSize, 1) });
  } catch {
    throw docxError('damaged');
  }
  if (out.length !== entry.uncompressedSize) throw docxError('damaged');
  return out;
}
