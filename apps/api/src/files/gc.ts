/**
 * Уборка содержимого, на которое больше никто не ссылается.
 *
 * Одинаковый файл хранится один раз и делится между вложениями записей,
 * письмами и картинками вики: удалять его вместе со строкой-владельцем нельзя —
 * у соседа он ещё нужен. Поэтому ключ проверяется по всем таблицам сразу,
 * и с диска уходит только то, на что не осталось ни одной ссылки.
 *
 * Уборка — не то, ради чего человек нажимал «удалить»: её падение не должно
 * отменять удаление. Поэтому здесь ничего не бросается наружу, а неудача
 * попадает в журнал.
 *
 * Ссылки ищутся во ВСЕХ аккаунтах — через bypassQuery. Было: через pool, под
 * RLS текущего аккаунта, а хранилище общее (ключ — sha256 содержимого,
 * storage.ts): одинаковый файл у двух аккаунтов — один блоб, и удаление
 * вложения у первого стирало файл второго. Bypass здесь безопасен: запрос
 * возвращает только переданные ключи, на которые никто не ссылается, —
 * ни строк, ни данных другого аккаунта наружу не уходит.
 */
import { bypassQuery } from '../db.js';
import { removeFile } from './storage.js';
import { log } from '../logger.js';

const lg = log('files/gc');

/**
 * Убрать с диска те ключи из списка, на которые не осталось ссылок.
 * Возвращает число удалённых файлов.
 */
export async function dropUnreferenced(storageKeys: readonly string[]): Promise<number> {
  const keys = [...new Set(storageKeys.filter((k) => typeof k === 'string' && k.length > 0))];
  if (keys.length === 0) return 0;

  try {
    const { rows } = await bypassQuery(
      /*
       * Список обязан расти вместе с числом таблиц-владельцев: вложения
       * статей вики (14.09.2026) и файлы багрепортов (16.09.2026) сюда сначала
       * не попали, а значит удаление вложения записи могло стереть с диска
       * файл, на который ссылается статья или репорт, — ссылка осталась бы, а
       * содержимого не стало. Версии шаблонов договоров (12.10.2026): шаблон,
       * сделанный из вложения, делит с ним файл — удаление вложения не должно
       * стирать шаблон.
       */
      `SELECT k AS key FROM unnest($1::text[]) AS k
        WHERE NOT EXISTS (SELECT 1 FROM record_attachments   a WHERE a.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM record_attachment_versions r WHERE r.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM email_attachments    e WHERE e.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM dev_wiki_images      w WHERE w.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM dev_wiki_attachments d WHERE d.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM bug_report_files     b WHERE b.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM document_template_versions v WHERE v.storage_key = k)
          AND NOT EXISTS (SELECT 1 FROM phone_call_recordings      p WHERE p.storage_key = k)`,
      [keys]
    );

    let removed = 0;
    for (const row of rows as Array<{ key: string }>) {
      if (await removeFile(row.key)) removed += 1;
    }
    return removed;
  } catch (e) {
    lg.warn({ err: e, keys: keys.length }, 'уборка неиспользуемых файлов не прошла');
    return 0;
  }
}
