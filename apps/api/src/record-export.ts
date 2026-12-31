// Выгрузка одной записи: JSON или архив вместе с файлами.
//
// Жучок №53: «Добавить возможность выгрузки задачи из detail (карточки задачи)
// в виде json или архива, если там файлы будут». Отдать задачу наружу —
// подрядчику, в переписку, в другую систему — было нечем: выгрузка есть только
// списком в CSV, а он теряет и описание, и ленту, и вложения.
//
// Формат JSON намеренно «плоский и читаемый человеком»: это не дамп таблиц, а
// снимок задачи, каким её видно в карточке. Идентификаторы внутренних таблиц
// сохраняем — по ним задачу можно найти обратно.

import { pool } from './db.js';
import { getRecord, recordReadScopeSql, type Viewer } from './records.js';
import { getRecordPage } from './record-page/model.js';
import { readStored } from './files/storage.js';
import { buildZip, type ZipFile } from './files/zip-write.js';
import { displayNameSql } from './user-name.js';
import { log } from './logger.js';
import { attachmentReadSql } from './files/attachment-visibility.js';

const lg = log('export');

/** Потолок архива: дальше выгрузка превращается в перенос базы. */
const ZIP_MAX_BYTES = 200 * 1024 * 1024;

/*
 * Та же очистка служебных заготовок и пустых комментариев из Planfix, что в
 * ленте карточки (records/feed.ts): экспорт отдаёт те же имена авторов и тот же
 * очищенный текст, который человек видит на экране (#541).
 */
const PLANFIX_PLACEHOLDER = String.raw`\{[a-z]+[0-9]*\}`;
const EMPTY_BRACKETS = String.raw`\[[[:space:]]*\][[:space:]]*:?`;
const cleanPlanfixSql = (expr: string): string => `btrim(
  regexp_replace(
    regexp_replace(
      regexp_replace(${expr}, '${PLANFIX_PLACEHOLDER}', '', 'g'),
      '${EMPTY_BRACKETS}', '', 'g'),
    '[[:space:]]{3,}', E'\\n\\n', 'g')
)`;
const NOT_EMPTY_IMPORTED_COMMENT_SQL = ` AND NOT (COALESCE(a.payload ? '_planfix', false)
  AND regexp_replace(translate(COALESCE(a.text, ''), chr(160) || chr(8203) || chr(8288) || chr(65279), ''), '[[:space:]]', '', 'g') = '')`;

export interface ExportedRecord {
  exportedAt: string;
  record: Record<string, unknown>;
  /** Описание — отдельная страница карточки, в записи его нет. */
  page: { html: string; updatedAt: string | null };
  assignees: Array<{ id: number; name: string }>;
  subtasks: Array<{ id: number; seq: number | null; title: string; status: string | null }>;
  comments: Array<{ id: number; author: string; text: string; createdAt: string }>;
  attachments: Array<{ id: number; filename: string; mime: string | null; size: number | null }>;
}

async function attachmentsOf(recordId: number, viewer: Viewer): Promise<Array<{
  id: number; filename: string; mime: string | null; size: number | null; storageKey: string;
}>> {
  const params: unknown[] = [recordId];
  const visibility = attachmentReadSql(viewer, params, '');
  const { rows } = await pool.query(
    `SELECT id, filename, mime_type AS mime, size_bytes AS size, storage_key AS "storageKey"
       FROM record_attachments WHERE record_id = $1 ${visibility} ORDER BY id`,
    params
  );
  return rows as Array<{
    id: number; filename: string; mime: string | null; size: number | null; storageKey: string;
  }>;
}

/**
 * Собрать задачу целиком.
 *
 * Права те же, что на чтение карточки: экспорт не должен показывать больше,
 * чем показывает экран. Поэтому первым делом — getRecord с viewer'ом.
 */
export async function exportRecord(id: number, viewer: Viewer): Promise<ExportedRecord | null> {
  const record = await getRecord(id, viewer);
  if (!record) return null;

  // Ошибка чтения — ошибка выгрузки, а не успешно экспортированное пустое описание.
  const page = await getRecordPage(id);

  const subtaskParams: unknown[] = [id];
  const subtaskScope = recordReadScopeSql(viewer, subtaskParams);
  const subtasks = (await pool.query(
    `SELECT r.id, r.seq, r.title, s.name AS status
       FROM records r LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.parent_id = $1 AND r.deleted_at IS NULL ${subtaskScope} ORDER BY r.id`,
    subtaskParams
  )).rows as ExportedRecord['subtasks'];

  const comments = (await pool.query(
    `SELECT a.id,
            COALESCE(
              CASE WHEN a.payload ? '_planfix' THEN NULLIF(btrim(a.payload->>'author'), '') END,
              ${displayNameSql('u')},
              ''
            ) AS author,
            CASE
              WHEN a.payload ? '_planfix' THEN ${cleanPlanfixSql('a.text')}
              ELSE a.text
            END AS text,
            a.created_at AS "createdAt"
       FROM record_actions a LEFT JOIN users u ON u.id = a.author_id
      WHERE a.record_id = $1 AND a.type = 'comment' AND a.text IS NOT NULL
        AND a.is_deleted = false ${viewer.isStaff ? '' : 'AND a.is_hidden = false'}
        ${NOT_EMPTY_IMPORTED_COMMENT_SQL}
      ORDER BY a.created_at, a.id`,
    [id]
  )).rows as Array<{ id: number; author: string; text: string; createdAt: Date }>;

  const files = await attachmentsOf(id, viewer);

  return {
    exportedAt: new Date().toISOString(),
    record: record as Record<string, unknown>,
    page: { html: page.content, updatedAt: page.updatedAt },
    assignees: (record.assignees ?? []) as Array<{ id: number; name: string }>,
    subtasks,
    comments: comments.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
    attachments: files.map(({ storageKey: _drop, ...rest }) => rest),
  };
}

/** Имя файла выгрузки: номер задачи и её название, без путей, кавычек и управляющих символов. */
export function exportFilename(
  record: { seq?: number | null; id: number; title?: string }, ext: string
): string {
  const cleaned = (record.title ?? '')
    // Заменяем одинокие суррогаты на U+FFFD (ES2022-совместимый аналог toWellFormed),
    // чтобы encodeURIComponent в Content-Disposition никогда не падал с URIError (#540).
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    // Убираем непечатные управляющие символы и BiDi-переопределения (кроме пробельных \t\n\r).
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C]+/g, '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Режем по Unicode code points в O(1) по памяти, а не по UTF-16 .slice(0, 80),
  // чтобы не разорвать суррогатную пару эмодзи на границе 80-го символа (#540).
  let title = '';
  let count = 0;
  for (const ch of cleaned) {
    if (count >= 80) break;
    title += ch;
    count += 1;
  }
  title = title.trim();
  return `${record.seq ?? record.id}${title ? ` ${title}` : ''}.${ext}`;
}

/**
 * Архив: та же выгрузка плюс сами файлы.
 *
 * Имя файла внутри архива предваряем его id: два вложения с именем image.png —
 * обычное дело, и без префикса второе затирало бы первое.
 *
 * Вложение, которого нет на диске, пропускаем и говорим об этом в самом
 * архиве: молча отдать неполный архив хуже, чем отдать его с оговоркой.
 */
export async function exportRecordZip(
  id: number, viewer: Viewer
): Promise<{ data: Buffer; filename: string } | null> {
  const data = await exportRecord(id, viewer);
  if (!data) return null;

  const stored = await attachmentsOf(id, viewer);
  const files: ZipFile[] = [
    { name: 'task.json', data: Buffer.from(JSON.stringify(data, null, 2), 'utf8') },
  ];
  const missing: string[] = [];
  let bytes = 0;

  for (const att of stored) {
    try {
      const body = await readStored(att.storageKey);
      bytes += body.length;
      if (bytes > ZIP_MAX_BYTES) {
        missing.push(`${att.filename} (архив вырос больше 200 МБ)`);
        continue;
      }
      files.push({ name: `files/${att.id}-${att.filename}`, data: body });
    } catch (e) {
      lg.warn({ err: e, recordId: id, attachmentId: att.id }, 'attachment missing on disk');
      missing.push(att.filename);
    }
  }

  if (missing.length > 0) {
    files.push({
      name: 'НЕ_ВОШЛО.txt',
      data: Buffer.from(
        `Эти вложения в архив не попали:\n${missing.map((m) => `— ${m}`).join('\n')}\n`,
        'utf8'
      ),
    });
  }

  const rec = data.record as { seq?: number | null; id: number; title?: string };
  return { data: buildZip(files), filename: exportFilename(rec, 'zip') };
}
