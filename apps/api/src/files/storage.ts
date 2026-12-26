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
import { mkdir, open, writeFile, stat, readFile, unlink } from 'node:fs/promises';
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
  // Ключ формируем сами, но всё равно проверяем: путь обязан остаться внутри ROOT.
  const abs = path.resolve(ROOT, storageKey);
  if (!abs.startsWith(path.resolve(ROOT) + path.sep)) {
    throw new Error('Недопустимый путь файла');
  }
  return abs;
}

/** Сохранить содержимое. Если такой файл уже есть — повторно не пишем. */
export async function putFile(content: Buffer): Promise<StoredFile> {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const storageKey = path.join(sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  const abs = absolutePath(storageKey);
  try {
    const st = await stat(abs);
    return { storageKey, sha256, size: st.size };
  } catch {
    // файла нет — пишем
  }
  await mkdir(path.dirname(abs), { recursive: true });
  await writeFile(abs, content);
  return { storageKey, sha256, size: content.length };
}

/**
 * Версия ещё не видна другим транзакциям во время публикации. Независимый
 * ключ не даст сборщику чужого вложения удалить её до фиксации в БД.
 */
export async function putVersionFile(content: Buffer): Promise<StoredFile> {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const storageKey = path.join('versions', sha256.slice(0, 2), randomUUID());
  const abs = absolutePath(storageKey);
  await mkdir(path.dirname(abs), { recursive: true });
  const handle = await open(abs, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content);
    } finally {
      await handle.close();
    }
  } catch (error) {
    await removeFile(storageKey);
    throw error;
  }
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
