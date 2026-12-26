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
import { pool, tx } from '../db.js';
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

/**
 * Правки описания одного человека подряд — одна строка истории.
 *
 * Редактор сохраняет страницу сам, по паузам в наборе: строка на каждое
 * сохранение завалила бы ленту десятками «изменил описание» за один заход.
 */
const PAGE_EDIT_SESSION_MINUTES = 30;

/**
 * Записать правку описания в ленту и «Историю» (жучок №180): прежде правка
 * страницы следа не оставляла вовсе. Сеанс правки — одна строка; в ней
 * помним, сколько было и стало текста, и когда правили последний раз.
 */
async function logPageEdit(
  c: pg.PoolClient, recordId: number, userId: number, beforePlain: string, afterPlain: string,
): Promise<void> {
  const recent = (await c.query(
    `SELECT id, payload FROM record_actions
      WHERE record_id=$1 AND author_id=$2 AND type='system' AND payload->>'kind'='page'
        AND created_at > now() - make_interval(mins => $3)
        AND id = (SELECT max(id) FROM record_actions WHERE record_id=$1)
      LIMIT 1`,
    [recordId, userId, PAGE_EDIT_SESSION_MINUTES]
  )).rows[0] as { id: number; payload: Record<string, unknown> | null } | undefined;
  if (recent) {
    await c.query(
      `UPDATE record_actions SET payload = payload || $2::jsonb WHERE id=$1`,
      [recent.id, JSON.stringify({ afterChars: afterPlain.length, lastEditAt: new Date().toISOString() })]
    );
    return;
  }
  const text = !beforePlain.trim() ? 'написал описание' : !afterPlain.trim() ? 'очистил описание' : 'изменил описание';
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1,$2,'system',$3,$4::jsonb)`,
    [recordId, userId, text, JSON.stringify({ kind: 'page', beforeChars: beforePlain.length, afterChars: afterPlain.length })]
  );
}

/** Сохранить страницу. Простой текст держим рядом — по нему работает поиск. */
export async function saveRecordPage(
  recordId: number, rawHtml: string, userId: number
): Promise<RecordPage> {
  const acc = await accountId();

  const exists = (await pool.query(
    'SELECT 1 FROM records WHERE id=$1 AND account_id=$2', [recordId, acc]
  )).rowCount;
  if (!exists) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

  const content = sanitizePageHtml(rawHtml);
  const plain = content ? htmlToPlainText(content) : '';

  const row = await tx(async (c) => {
    const before = (await c.query(
      'SELECT content, plain FROM record_pages WHERE account_id=$1 AND record_id=$2 FOR UPDATE', [acc, recordId]
    )).rows[0] as { content: string; plain: string | null } | undefined;
    const saved = (await c.query(
      `INSERT INTO record_pages (account_id, record_id, content, plain, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (record_id) DO UPDATE
         SET content = EXCLUDED.content, plain = EXCLUDED.plain,
             updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING record_id AS "recordId", content, updated_at AS "updatedAt", updated_by AS "updatedBy"`,
      [acc, recordId, content, plain, userId]
    )).rows[0] as PageRow;
    // Ничего не поменялось (повторное автосохранение) — в историю не пишем.
    if ((before?.content ?? '') !== content) await logPageEdit(c, recordId, userId, before?.plain ?? '', plain);
    return saved;
  });

  return toPage(row);
}
