// Картинки страницы записи: канонический адрес в хранимом HTML и blob для показа.
//
// Файлы отдаются под обычной аутентификацией, а <img src> уходит без заголовка
// Authorization — тег такого не умеет. Поэтому в документе живут два разных
// адреса:
//
//   /api/files/<sha256>  — канонический, он и лежит в базе;
//   blob:…               — временный, только для показа в текущей вкладке.
//
// При открытии страницы канонические адреса меняются на blob (содержимое
// подтягивается запросом с токеном), при сохранении — обратно. Тот же приём уже
// применяется в проекте для вложений и документов (RecordFilesTab,
// document-utils) — здесь он лишь распространён на разметку.
//
// Обратная замена продублирована на сервере: санитайзер страницы пропускает
// только /api/files/<sha256>, поэтому blob-адрес в базу не попадёт при любом
// сбое здесь. Но полагаться на это нельзя — вырезанная картинка выглядит как
// потеря содержимого, поэтому считаем неразрешённые и предупреждаем человека.

/** Канонический адрес картинки в хранимом HTML. */
const CANONICAL_RE = /\/api\/files\/([a-f0-9]{64})/g;

/** Адрес blob в атрибуте src. */
const BLOB_SRC_RE = /src="(blob:[^"]+)"/g;

/** Ключи картинок, встречающихся в разметке (без повторов, в порядке появления). */
export function imageKeysIn(html: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(CANONICAL_RE)) {
    const key = m[1]!;
    if (!seen.has(key)) { seen.add(key); out.push(key); }
  }
  return out;
}

/**
 * Разметка для показа: канонические адреса → blob.
 *
 * Ключ без записи в карте остаётся как есть: пусть картинка не загрузится, чем
 * подменится на чужую или исчезнет из документа.
 */
export function toDisplayHtml(html: string, keyToBlob: ReadonlyMap<string, string>): string {
  return html.replace(CANONICAL_RE, (whole, key: string) => keyToBlob.get(key) ?? whole);
}

export interface StorageHtml {
  html: string;
  /** Сколько blob-адресов не удалось вернуть к каноническому виду. */
  unresolved: number;
}

/**
 * Разметка для сохранения: blob → канонические адреса.
 *
 * Неизвестный blob оставляем как есть и сообщаем о нём счётчиком: сервер такую
 * картинку вырежет, и человек должен узнать об этом до того, как обнаружит
 * пропажу сам.
 */
export function toStorageHtml(html: string, blobToKey: ReadonlyMap<string, string>): StorageHtml {
  let unresolved = 0;
  const out = html.replace(BLOB_SRC_RE, (whole, url: string) => {
    const key = blobToKey.get(url);
    if (!key) { unresolved++; return whole; }
    return `src="/api/files/${key}"`;
  });
  return { html: out, unresolved };
}

/**
 * Ссылки на blob, которые больше не встречаются в разметке.
 *
 * Каждый objectURL держит содержимое в памяти вкладки до явного отзыва: без
 * уборки страница с десятком удалённых скриншотов утекает мегабайтами.
 */
export function orphanBlobs(html: string, blobToKey: ReadonlyMap<string, string>): string[] {
  return [...blobToKey.keys()].filter((url) => !html.includes(url));
}
