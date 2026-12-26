import type pg from 'pg';
import { pool, tx } from '../db.js';
import { emit } from '../events.js';
import { accountId } from '../metamodel.js';
import { getAiProvider } from '../ai/provider.js';
import { notifyMany } from '../notifications.js';
import { t, type DomainEventType } from '@avateam/shared';
import { sanitizeCommentHtml, extractMentions, htmlToPlainText } from '../comments/rich-text.js';
import { commentAttachmentFiles } from '../comments/attachments.js';
import type { ImagePoint } from '../files/attachment-points.js';
import { recordReadScopeSql, withRecordActor, type Viewer } from './scope.js';
import { viewerOfActor } from './rights.js';
import { watcherUserIds } from './assignees.js';
import { getRecord } from './read.js';

// record.comment_added пока не входит в таксономию DomainEventType (её владелец —
// метамодель/shared). Тип события — обычная строка в БД; приводим литерал, чтобы
// не редактировать чужой пакет и сохранить строгий TS.
const COMMENT_ADDED_EVENT = 'record.comment_added' as DomainEventType;

// @упоминание: @login, где login = [A-Za-z0-9_.-]+ (тот же набор символов, что
// допускают логины). Глобальный флаг — собираем все вхождения в тексте.
const MENTION_RE = /@([A-Za-z0-9_.-]+)/g;

/** Извлекает уникальные login-токены из @упоминаний в тексте (без ведущего @). */
export function parseMentionLogins(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(MENTION_RE)) {
    if (m[1]) found.add(m[1]);
  }
  return [...found];
}

/**
 * По набору @login-токенов находит id существующих пользователей аккаунта.
 * Сопоставление логинов нечувствительно к регистру (lower(login)). Работает в
 * переданной транзакции, чтобы уведомления были атомарны с комментарием.
 */
async function mentionedUserIds(
  c: pg.PoolClient, acc: number, logins: string[]
): Promise<number[]> {
  if (!logins.length) return [];
  const rows = (await c.query(
    `SELECT id FROM users WHERE account_id=$1 AND lower(login) = ANY($2::text[])`,
    [acc, logins.map((l) => l.toLowerCase())]
  )).rows as { id: number }[];
  return rows.map((r) => r.id);
}

/**
 * Добавляет пользовательский комментарий в ленту записи и эмитит событие
 * record.comment_added (может тригерить сценарии). Возвращает обновлённую запись.
 *
 * Уведомления: @упоминания существующих пользователей получают тип 'mention',
 * остальные исполнители записи — тип 'comment' (как и раньше). Автор не
 * уведомляется, упомянутый исполнитель получает только mention (без дубля).
 */
export interface AddCommentOpts {
  /** Trusted internal event only: actor identifies its source, not its authority. Never accepted from HTTP/MCP. */
  system?: boolean;
  /** Вложения этой же записи, загруженные перед отправкой комментария. */
  attachmentIds?: number[];
  /** Точка на определённой версии опубликованного изображения. */
  imagePoint?: ImagePoint;
  /** Стабильный ключ внутреннего события: повтор не создаёт вторую запись ленты. */
  idempotencyKey?: string;
  /** Для пользовательского ответа фильтруем поля и внутренние действия. */
  viewer?: Viewer;
  /** Ответ в треде: id родительского действия этой же записи. */
  parentActionId?: number | null;
  /** Внутренний/скрытый комментарий (для будущей фильтрации внешним ролям). */
  isHidden?: boolean;
  /**
   * Оформленный текст из редактора. Очищается на сервере; из него же берутся
   * упоминания. Пусто — обычный комментарий без оформления, как раньше.
   */
  html?: string | null;
  /** Кому об этом комментарии не сообщать: их уже известили отдельно или просили не извещать. */
  quietUserIds?: readonly number[];
}

/**
 * Связать текущую запись с упомянутыми в комментарии.
 *
 * Существование записи проверяем в рамках аккаунта: идентификатор приходит из
 * браузера, и по чужому номеру связь появляться не должна. Повторное упоминание
 * второй связи не создаёт. Возвращает номера действительно связанных записей.
 */
export async function linkMentionedRecords(
  c: pg.PoolClient, acc: number, recordId: number, ids: readonly number[]
): Promise<number[]> {
  const wanted = [...new Set(ids)].filter((rid) => rid !== recordId);
  if (wanted.length === 0) return [];

  const existing = (await c.query(
    'SELECT id FROM records WHERE account_id=$1 AND id = ANY($2::bigint[])',
    [acc, wanted]
  )).rows as { id: number }[];

  const linked: number[] = [];
  for (const row of existing) {
    const toId = Number(row.id);
    await c.query(
      `INSERT INTO record_links (from_id, to_id, kind)
       SELECT $1, $2, 'mention'
        WHERE NOT EXISTS (
          SELECT 1 FROM record_links
           WHERE kind='mention' AND ((from_id=$1 AND to_id=$2) OR (from_id=$2 AND to_id=$1)))`,
      [recordId, toId]
    );
    linked.push(toId);
  }
  return linked;
}

export async function addComment(
  id: number, text: string, actorId: number, opts?: AddCommentOpts
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | null> {
  if (opts?.system && (opts.attachmentIds?.length || opts.imagePoint || opts.parentActionId != null || opts.isHidden || opts.viewer)) {
    throw Object.assign(new Error('System comments cannot carry user attachment, thread or visibility options'), { status: 400 });
  }
  return opts?.system ? addCommentInPermissionContext(id, text, actorId, opts)
    : withRecordActor(actorId, () => addCommentInPermissionContext(id, text, actorId, opts));
}

async function addCommentInPermissionContext(
  id: number, text: string, actorId: number, opts?: AddCommentOpts
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | null> {
  const acc = await accountId();
  const viewer = opts?.system ? undefined : await viewerOfActor(actorId, acc);
  if (!opts?.system) {
    const record = viewer ? await getRecord(id, viewer) : null;
    if (!record) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    if (!record.rights?.comment) throw Object.assign(new Error('Комментирование записи запрещено'), { status: 403 });
  }
  if (opts?.isHidden && !viewer?.isStaff) throw Object.assign(new Error('Внутренние комментарии доступны только сотрудникам'), { status: 403 });
  let imagePoint: ImagePoint | undefined;
  let hiddenImage = false;
  if (opts?.imagePoint && viewer) {
    const { imagePointSchema, visibleImage } = await import('../files/attachment-points.js');
    imagePoint = imagePointSchema.parse(opts.imagePoint);
    hiddenImage = (await visibleImage(id, imagePoint, viewer)).isHidden;
  }
  await tx(async (c) => {
    let isHidden = hiddenImage || opts?.isHidden === true;
    const rec = (await c.query('SELECT title FROM records WHERE id=$1 AND account_id=$2', [id, acc])).rows[0] as
      { title: string } | undefined;
    if (!rec) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

    if (opts?.idempotencyKey) {
      // Проверка и запись под одной блокировкой и в одной транзакции:
      // два worker-а или повтор после обрыва соединения не дублируют ленту.
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${acc}:${id}:${opts.idempotencyKey}`,
      ]);
      const exists = await c.query(
        "SELECT 1 FROM record_actions WHERE record_id=$1 AND type='comment' AND payload->>'idempotencyKey'=$2 LIMIT 1",
        [id, opts.idempotencyKey]
      );
      if (exists.rowCount) return;
    }

    // Ответ в треде: родитель должен быть действием ЭТОЙ же записи.
    let parentId: number | null = null;
    if (opts?.parentActionId != null) {
      const parent = (await c.query(
        'SELECT is_hidden FROM record_actions WHERE id=$1 AND record_id=$2', [opts.parentActionId, id]
      )).rows[0] as { is_hidden: boolean } | undefined;
      if (!parent || (parent.is_hidden && !viewer?.isStaff)) throw Object.assign(new Error('Комментарий-родитель не найден'), { status: 400 });
      isHidden ||= parent.is_hidden;
      parentId = opts.parentActionId;
    }

    // Оформленный текст очищаем ЗДЕСЬ: очистка в браузере — удобство, а не
    // защита, её обходит прямой запрос к API.
    const html = sanitizeCommentHtml(opts?.html);
    const richMentions = html ? extractMentions(html) : [];

    // Простой текст остаётся главным: по нему ищут, его шлют в уведомления, и
    // его понимают все прежние записи ленты. При оформлении выводим его из HTML,
    // чтобы текст и разметка не разъезжались.
    const plainText = html ? (htmlToPlainText(html) || text) : text;
    const files = await commentAttachmentFiles(c, acc, id, opts?.attachmentIds, { actorId, isHidden });

    // @упоминания: id существующих пользователей аккаунта (кроме автора). Берём
    // и из разметки редактора, и из текста — на случай, когда человек написал
    // @login руками.
    const loginIds = await mentionedUserIds(c, acc, parseMentionLogins(plainText));
    const nodeIds = richMentions.filter((m) => m.kind === 'user').map((m) => m.id);
    const mentioned = [...new Set([...loginIds, ...nodeIds])].filter((uid) => uid !== actorId);

    // Упоминание записи — это настоящая связь, а не просто ссылка в тексте:
    // упомянутый договор должен быть виден в связях обеих карточек.
    const mentionedRecords = await linkMentionedRecords(
      c, acc, id, richMentions.filter((m) => m.kind === 'record').map((m) => m.id)
    );

    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload, parent_action_id, is_hidden)
       VALUES ($1,$2,'comment',$3,$4,$5,$6)`,
      [id, actorId, plainText,
       JSON.stringify({ by: 'user', mentions: mentioned, html: html || undefined, records: mentionedRecords,
         files: files.length ? files : undefined, imagePoint,
         idempotencyKey: opts?.idempotencyKey }),
       parentId, isHidden]
    );
    await emit(c, { accountId: acc, aggregateType: 'record', aggregateId: id, type: COMMENT_ADDED_EVENT,
      payload: { recordId: id }, actorId });

    const mentionedSet = new Set(mentioned);
    await notifyMany(acc, mentioned, 'mention', t('Вас упомянули в «{title}»', { title: rec.title }), id, c);

    // Уведомляем исполнителей записи, кроме автора и уже упомянутых (без дубля).
    const recipients = (await watcherUserIds(c, id, actorId)).filter((uid) => !mentionedSet.has(uid) && !opts?.quietUserIds?.includes(uid));
    await notifyMany(acc, recipients, 'comment', t('Новый комментарий в «{title}»', { title: rec.title }), id, c);
  });
  return getRecord(id, opts?.viewer);
}

/**
 * Тоггл реакции текущего пользователя на действие ленты. Реакции хранятся в
 * record_actions.payload.reactions = { "<emoji>": [userId, ...] }.
 *
 * Поведение: если userId уже в массиве emoji — убираем (пустой массив emoji
 * удаляется целиком), иначе добавляем. Проверяет принадлежность действия аккаунту
 * через JOIN records. Возвращает обновлённый объект reactions.
 */
export async function toggleReaction(
  actionId: number, userId: number, emoji: string
): Promise<Record<string, number[]>> {
  const acc = await accountId();
  const viewer = await viewerOfActor(userId, acc);
  if (!viewer) throw Object.assign(new Error('Нужен вход в систему'), { status: 401 });
  return tx(async (c) => {
    const params: unknown[] = [actionId, acc];
    const scope = recordReadScopeSql(viewer, params);
    const row = (await c.query(
      `SELECT a.payload FROM record_actions a
       JOIN records r ON r.id = a.record_id
       WHERE a.id = $1 AND r.account_id = $2
         AND r.deleted_at IS NULL ${scope} ${viewer.isStaff ? '' : 'AND NOT a.is_hidden'}
       FOR UPDATE OF a`,
      params
    )).rows[0] as { payload: Record<string, unknown> | null } | undefined;
    if (!row) throw Object.assign(new Error('Действие не найдено'), { status: 404 });

    const payload: Record<string, unknown> = { ...(row.payload ?? {}) };
    const prev = (payload.reactions ?? {}) as Record<string, unknown>;
    // Иммутабельно собираем новую карту реакций.
    const reactions: Record<string, number[]> = {};
    for (const [key, val] of Object.entries(prev)) {
      if (Array.isArray(val)) reactions[key] = val.filter((x): x is number => typeof x === 'number');
    }

    const current = reactions[emoji] ?? [];
    const has = current.includes(userId);
    const next = has ? current.filter((u) => u !== userId) : [...current, userId];
    if (next.length) reactions[emoji] = next;
    else delete reactions[emoji];

    const nextPayload = { ...payload, reactions };
    await c.query('UPDATE record_actions SET payload = $1 WHERE id = $2',
      [JSON.stringify(nextPayload), actionId]);
    return reactions;
  });
}

/**
 * Строит ИИ-черновик ответа по контексту записи (тема + последнее входящее
 * сообщение/комментарий). НЕ сохраняет результат в ленту — только возвращает текст.
 * Офлайн-безопасно: провайдер имеет детерминированный мок.
 */
export async function aiDraftForRecord(id: number, viewer: Viewer, prompt?: string): Promise<{ text: string }> {
  // Проверяем видимость до чтения контекста и обращения к внешнему провайдеру.
  const rec = await getRecord(id, viewer);
  if (!rec) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

  // is_hidden=false: черновик пишется для отправки клиенту, а внутренний
  // комментарий предназначен своим. Без условия он уходит внешнему ИИ-провайдеру
  // и возвращается в теле ответа, который сотрудник отправит клиенту не глядя.
  const lastMsg = (await pool.query(
    `SELECT text FROM record_actions
      WHERE record_id=$1 AND text IS NOT NULL
        AND (direction='in' OR type='comment')
        AND is_hidden = false
      ORDER BY id DESC LIMIT 1`,
    [id]
  )).rows[0] as { text: string } | undefined;

  const context = [
    rec.title ? `Тема: ${rec.title}` : null,
    lastMsg?.text ? `Сообщение клиента: ${lastMsg.text}` : null,
  ].filter(Boolean).join('\n');

  const base = prompt && prompt.trim()
    ? prompt.trim()
    : 'Составь вежливый профессиональный черновик ответа клиенту на русском.';
  const fullPrompt = context ? `${base}\n\n${context}` : base;

  const text = await getAiProvider().complete({
    system: 'Ты — ассистент службы поддержки и продаж. Пиши кратко, по делу, на русском.',
    prompt: fullPrompt,
    maxTokens: 400,
  });
  return { text };
}
