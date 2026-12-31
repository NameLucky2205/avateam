// Страница записи: развёрнутое описание задачи, проекта или договора.
//
// Одна страница на запись. Правится редактором, поэтому приходит размеченной —
// и очищается ЗДЕСЬ, как и комментарии: очистка в браузере обходится прямым
// запросом к API.
//
// Набор разметки шире, чем у комментария: страница — это документ, в ней
// уместны заголовки всех уровней и таблицы.

import sanitizeHtml from 'sanitize-html';
import type pg from 'pg';
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { htmlToPlainText, commentSanitizeOptions } from '../comments/rich-text.js';

const MAX_CONTENT = 500_000;

export const pageSanitizeOptions: sanitizeHtml.IOptions = {
  ...commentSanitizeOptions,
  // allowedTags у sanitize-html может быть false («разрешить всё»); у нас он
  // всегда список, но проверку оставляем — молча разрешить всё нельзя.
  allowedTags: [
    ...(Array.isArray(commentSanitizeOptions.allowedTags) ? commentSanitizeOptions.allowedTags : []),
    'h1', 'h4', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
    // Документ: сворачиваемый блок, выноска и картинки.
    'details', 'summary', 'aside', 'img', 'nav',
    // Встроенный документ (Google, Figma) хранится ССЫЛКОЙ в <figure>, а не
    // чужим <iframe>: рамку рисует браузер при показе, в базу она не попадает.
    'figure',
  ],
  allowedAttributes: {
    ...(commentSanitizeOptions.allowedAttributes ?? {}),
    // Объединённые ячейки и ширина колонок: без них таблица рассыпается на
    // части при повторном открытии страницы.
    td: ['colspan', 'rowspan', 'colwidth', 'style'],
    th: ['colspan', 'rowspan', 'colwidth', 'style'],
    details: ['open'],
    aside: ['data-callout'],
    nav: ['data-toc'],
    figure: ['data-embed'],
    // Картинке НЕ даём srcset и sizes: это второй канал адреса мимо проверки src.
    img: ['src', 'alt', 'title', 'width', 'height', 'loading', 'decoding', 'referrerpolicy'],
    // Заголовкам нужен якорь для оглавления; значение переписывается ниже.
    h1: ['style', 'id'], h2: ['style', 'id'], h3: ['style', 'id'], h4: ['style', 'id'],
  },

  transformTags: {
    ...(commentSanitizeOptions.transformTags ?? {}),

    /**
     * Вид выноски — только из перечня. Свободное значение атрибута позволяет
     * подобрать чужой класс оформления и выдать свою врезку за системное
     * предупреждение.
     */
    aside: (_tag, attribs) => {
      const kind = String(attribs['data-callout'] ?? '');
      const allowed = ['info', 'warn', 'success', 'danger', 'note'];
      const out: Record<string, string> = allowed.includes(kind) ? { 'data-callout': kind } : {};
      return { tagName: 'aside', attribs: out };
    },

    /**
     * Картинка допускается ТОЛЬКО из нашего хранилища. Произвольный адрес — это
     * внешний следящий пиксель (кто и когда открыл договор) и обращение сервера
     * или браузера к адресам внутренней сети.
     */
    img: (_tag, attribs) => {
      const src = String(attribs.src ?? '');
      const empty: Record<string, string> = {};
      if (!/^\/api\/files\/[A-Za-z0-9._-]+$/.test(src)) return { tagName: 'img', attribs: empty };

      const size = (v: unknown): string | undefined => {
        const n = Number(v);
        return Number.isInteger(n) && n > 0 && n <= 4096 ? String(n) : undefined;
      };
      const width = size(attribs.width);
      const height = size(attribs.height);

      const out: Record<string, string> = {
          src,
          alt: String(attribs.alt ?? '').slice(0, 300),
          loading: 'lazy',
          decoding: 'async',
          referrerpolicy: 'no-referrer',
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
      };
      return { tagName: 'img', attribs: out };
    },
  },

  // Пустые теги без содержимого выбрасываем, иначе картинка с отклонённым
  // адресом остаётся пустой рамкой непонятного назначения.
  exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
};

export interface RecordPage {
  recordId: number;
  content: string;
  updatedAt: string | null;
  updatedBy: number | null;
}

export function sanitizePageHtml(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return sanitizeHtml(trimmed.slice(0, MAX_CONTENT), pageSanitizeOptions).trim();
}

interface PageRow {
  recordId: number;
  content: string;
  updatedAt: Date | string | null;
  updatedBy: number | null;
}

function toPage(row: PageRow): RecordPage {
  return {
    recordId: Number(row.recordId),
    content: row.content ?? '',
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    updatedBy: row.updatedBy == null ? null : Number(row.updatedBy),
  };
}

/**
 * Страница записи. Её отсутствие — не ошибка: страницу просто ещё не писали.
 *
 * Если страницы нет, а описание пришло из Weeek, показываем его: до сих пор
 * оно было видно в карточке, но не открывалось редактором — человек видел
 * текст и не мог его исправить. Первое сохранение переносит текст сюда.
 */
export async function getRecordPage(recordId: number): Promise<RecordPage> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT record_id AS "recordId", content, updated_at AS "updatedAt", updated_by AS "updatedBy"
       FROM record_pages WHERE account_id=$1 AND record_id=$2`,
    [acc, recordId]
  )).rows[0] as PageRow | undefined;
  if (row) return toPage(row);

  const imported = (await pool.query(
    `SELECT data->>'_weeekDescription' AS html FROM records WHERE id=$1 AND account_id=$2`,
    [recordId, acc]
  )).rows[0]?.html as string | undefined;

  return {
    recordId,
    content: imported ? sanitizePageHtml(imported) : '',
    updatedAt: null,
    updatedBy: null,
  };
}

/** Проверить, есть ли у записи сохранённая страница в record_pages (#542). */
export async function hasRecordPage(recordId: number, db: Db = pool): Promise<boolean> {
  const acc = await accountId();
  const res = await db.query(
    'SELECT 1 FROM record_pages WHERE account_id=$1 AND record_id=$2 LIMIT 1',
    [acc, recordId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Скопировать актуальную страницу записи (record_pages) в транзакцию создания
 * копии (cloneRecord / spawnRecurringCopy, #542). Переносит даже пустую строку,
 * если исходное описание очистили, чтобы копия не откатывалась к _weeekDescription.
 */
export async function copyRecordPageInTx(
  c: Db,
  acc: number,
  sourceRecordId: number,
  targetRecordId: number,
  actorId: number | null,
): Promise<boolean> {
  const res = await c.query(
    `INSERT INTO record_pages (account_id, record_id, content, plain, updated_by, updated_at)
     SELECT $1, $3, content, plain, $4, now()
       FROM record_pages
      WHERE account_id = $1 AND record_id = $2
     ON CONFLICT (record_id) DO UPDATE
       SET content = EXCLUDED.content,
           plain = EXCLUDED.plain,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()`,
    [acc, sourceRecordId, targetRecordId, actorId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Правки описания одного человека подряд — одна строка истории.
 *
 * Редактор сохраняет страницу сам, по паузам в наборе: строка на каждое
 * сохранение завалила бы ленту десятками «изменил описание» за один заход.
 */
const PAGE_EDIT_SESSION_MINUTES = 30;

export type RecordPageEditSource = 'erp' | 'gitlab';

export interface SaveRecordPageOptions {
  /** Источник правки страницы: по умолчанию 'erp' (пользователь/MCP), для синхронизации GitLab — 'gitlab' (#583). */
  source?: RecordPageEditSource;
  /** SHA-256 синхронизированного из GitLab HTML — сохраняется в той же транзакции, что и страница. */
  gitlabSyncedHash?: string;
}

/**
 * Записать правку описания в ленту и «Историю» (жучок №180): прежде правка
 * страницы следа не оставляла вовсе. Сеанс правки — одна строка; в ней
 * помним, сколько было и стало текста, и когда правили последний раз.
 */
async function logPageEdit(
  c: pg.PoolClient,
  recordId: number,
  userId: number,
  beforePlain: string,
  afterPlain: string,
  source: RecordPageEditSource = 'erp',
): Promise<void> {
  const recent = (await c.query(
    `SELECT id, payload FROM record_actions
      WHERE record_id=$1 AND author_id=$2 AND type='system' AND payload->>'kind'='page'
        AND COALESCE(payload->>'source', 'erp') = $4
        AND created_at > now() - make_interval(mins => $3)
        AND id = (SELECT max(id) FROM record_actions WHERE record_id=$1)
      LIMIT 1`,
    [recordId, userId, PAGE_EDIT_SESSION_MINUTES, source]
  )).rows[0] as { id: number; payload: Record<string, unknown> | null } | undefined;
  if (recent) {
    await c.query(
      `UPDATE record_actions SET payload = payload || $2::jsonb WHERE id=$1`,
      [recent.id, JSON.stringify({ source, afterChars: afterPlain.length, lastEditAt: new Date().toISOString() })]
    );
    return;
  }
  const text = !beforePlain.trim() ? 'написал описание' : !afterPlain.trim() ? 'очистил описание' : 'изменил описание';
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1,$2,'system',$3,$4::jsonb)`,
    [recordId, userId, text, JSON.stringify({ kind: 'page', source, beforeChars: beforePlain.length, afterChars: afterPlain.length })]
  );
}

/** Сохранить страницу. Простой текст держим рядом — по нему работает поиск. */
export async function saveRecordPage(
  recordId: number, rawHtml: string, userId: number, opts: SaveRecordPageOptions = {}
): Promise<RecordPage> {
  const source: RecordPageEditSource = opts.source === 'gitlab' ? 'gitlab' : 'erp';
  const acc = await accountId();

  const exists = (await pool.query(
    'SELECT 1 FROM records WHERE id=$1 AND account_id=$2', [recordId, acc]
  )).rowCount;
  if (!exists) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

  const content = sanitizePageHtml(rawHtml);
  const plain = content ? htmlToPlainText(content) : '';

  const row = await tx(async (c) => {
    const before = (await c.query(
      'SELECT record_id AS "recordId", content, plain, updated_at AS "updatedAt", updated_by AS "updatedBy" FROM record_pages WHERE account_id=$1 AND record_id=$2 FOR UPDATE',
      [acc, recordId]
    )).rows[0] as (PageRow & { plain: string | null }) | undefined;
    const persistGitLabHash = async (): Promise<void> => {
      if (source !== 'gitlab' || !opts.gitlabSyncedHash) return;
      await c.query(
        `UPDATE records
            SET data = jsonb_set(
                  jsonb_set(COALESCE(data, '{}'::jsonb), '{_gitlabIssue}', COALESCE(data->'_gitlabIssue', '{}'::jsonb), true),
                  '{_gitlabIssue,pageSyncedHash}',
                  to_jsonb($3::text),
                  true
                )
          WHERE id = $1 AND account_id = $2`,
        [recordId, acc, opts.gitlabSyncedHash],
      );
    };
    // Повторное сохранение без изменений не двигает updated_at и не пишет в историю (#583).
    if (before && (before.content ?? '') === content) {
      await persistGitLabHash();
      return before;
    }
    const saved = (await c.query(
      `INSERT INTO record_pages (account_id, record_id, content, plain, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (record_id) DO UPDATE
         SET content = EXCLUDED.content, plain = EXCLUDED.plain,
             updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING record_id AS "recordId", content, updated_at AS "updatedAt", updated_by AS "updatedBy"`,
      [acc, recordId, content, plain, userId]
    )).rows[0] as PageRow;
    if ((before?.content ?? '') !== content) await logPageEdit(c, recordId, userId, before?.plain ?? '', plain, source);
    // После сохранения страницы устаревшее импортированное описание Weeek больше
    // не показывается (getRecordPage читает record_pages), но оставалось в
    // records.data и попадало в records.search_vector (#588).
    await c.query(
      `UPDATE records SET data = data - '_weeekDescription'
        WHERE id = $1 AND account_id = $2 AND data ? '_weeekDescription'`,
      [recordId, acc],
    );
    await persistGitLabHash();
    return saved;
  });

  return toPage(row);
}
