// Файловое хранилище: содержимое файлов лежит на диске, метаданные — в БД.
//
// Почему не в базе: документы договоров это десятки и сотни мегабайт, в Postgres
// они раздували бы бэкапы и выгрузки. Почему не S3: одна машина и уже настроенные
// бэкапы каталога — лишняя внешняя зависимость здесь ничего не даёт.
//
// Раскладка: <FILES_DIR>/ab/cd/<sha256> — по первым байтам суммы, чтобы в одном
// каталоге не оказалось десятков тысяч файлов. Одинаковое содержимое хранится
// один раз: один документ часто висит на нескольких договорах.

import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { createReadStream, type ReadStream } from 'node:fs';
import path from 'node:path';

const ROOT = process.env.FILES_DIR || path.resolve(process.cwd(), '../../var/files');

export interface StoredFile {
  storageKey: string;   // относительный путь внутри хранилища
  sha256: string;
  size: number;
}

/** Путь на диске по ключу хранения. Ключ наружу не отдаём — только id вложения. */
export function absolutePath(storageKey: string): string {
  if (!storageKey || storageKey.includes('\0')) {
    throw new Error('Недопустимый путь файла');
  }
  // Ключ формируем сами, но всё равно проверяем: путь обязан остаться внутри ROOT.
  const root = path.resolve(ROOT);
  const abs = path.resolve(root, storageKey);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (!abs.startsWith(prefix)) {
    throw new Error('Недопустимый путь файла');
  }
  return abs;
}

async function sha256OfFile(absPath: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(absPath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/**
 * Атомарная запись: пишем во временный файл в том же каталоге, сбрасываем на
 * диск и переименовываем в итоговый путь. При сбое (ENOSPC, обрыв процесса)
 * недописанный временный файл удаляется, а итоговый путь остаётся нетронутым (#712).
 */
async function writeAtomic(storageKey: string, content: Buffer): Promise<void> {
  const abs = absolutePath(storageKey);
  await mkdir(path.dirname(abs), { recursive: true });
  const tmpKey = path.join(path.dirname(storageKey), `.${path.basename(storageKey)}.${randomUUID()}.tmp`);
  const tmpAbs = absolutePath(tmpKey);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(tmpAbs, 'wx', 0o600);
    await handle.writeFile(content);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tmpAbs, abs);
  } catch (error) {
    if (handle) {
      try { await handle.close(); } catch { /* ignore close error during cleanup */ }
    }
    try { await unlink(tmpAbs); } catch { /* ignore unlink error during cleanup */ }
    throw error;
  }
}

/** Сохранить содержимое. Если такой целый файл уже есть — повторно не пишем. */
export async function putFile(content: Buffer): Promise<StoredFile> {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const storageKey = path.join(sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  const abs = absolutePath(storageKey);
  try {
    const st = await lstat(abs);
    if (st.isFile() && st.size === content.length && (await sha256OfFile(abs)) === sha256) {
      return { storageKey, sha256, size: content.length };
    }
  } catch {
    // файла нет или недоступен — пишем атомарно
  }
  await writeAtomic(storageKey, content);
  return { storageKey, sha256, size: content.length };
}

/**
 * Версия ещё не видна другим транзакциям во время публикации. Независимый
 * ключ не даст сборщику чужого вложения удалить её до фиксации в БД.
 */
export async function putVersionFile(content: Buffer): Promise<StoredFile> {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const storageKey = path.join('versions', sha256.slice(0, 2), randomUUID());
  await writeAtomic(storageKey, content);
  return { storageKey, sha256, size: content.length };
}

/** Поток для отдачи файла клиенту (не читаем целиком в память). */
export function fileStream(storageKey: string): ReadStream {
  return createReadStream(absolutePath(storageKey));
}

/** Содержимое файла — для разбора документа. */
export async function readStored(storageKey: string): Promise<Buffer> {
  return readFile(absolutePath(storageKey));
}

/** Есть ли файл на диске (метаданные могли пережить потерю содержимого). */
export async function exists(storageKey: string): Promise<boolean> {
  try {
    await stat(absolutePath(storageKey));
    return true;
  } catch {
    return false;
  }
}

/**
 * Удалить содержимое с диска. Вызывать только тогда, когда на ключ больше
 * никто не ссылается: одинаковое содержимое хранится один раз и делится
 * между вложениями (см. gc.ts). Нет файла — это не ошибка.
 */
export async function removeFile(storageKey: string): Promise<boolean> {
  try {
    await unlink(absolutePath(storageKey));
    return true;
  } catch {
    return false;
  }
}

export function filesRoot(): string {
  return path.resolve(ROOT);
}
