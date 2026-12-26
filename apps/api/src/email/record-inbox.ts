import type pg from 'pg';
import type { InboundFrom } from '../channels/inbound.js';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { resolveBinding, type AutoReplyConfig } from './bindings.js';

/**
 * Виртуальный почтовый ящик записи.
 *
 * У любой записи есть собственный e-mail вида `{typeKey}-{recordId}@{INBOX_DOMAIN}`
 * (напр. `deal-1072@inbox.avateam.app`). Письма на этот адрес попадают в ЛЕНТУ
 * записи (record_actions, type='email', direction='in'), а не в личный ящик
 * пользователя. Это адресная маршрутизация входящих прямо на запись.
 */

// ─── Константы ──────────────────────────────────────────────────────────────────

/** Домен виртуальных ящиков записей (override через process.env.INBOX_DOMAIN). */
export const INBOX_DOMAIN: string = process.env.INBOX_DOMAIN || 'inbox.avateam.app';

// typeKey — нижний регистр + подчёркивания; id — целое; домен сверяем отдельно.
const ADDRESS_RE = /^([a-z_]+)-(\d+)@(.+)$/;

// ─── Адрес ↔ запись ───────────────────────────────────────────────────────────

/** Виртуальный адрес записи: `{typeKey}-{recordId}@{INBOX_DOMAIN}`. */
export function recordInboxAddress(typeKey: string, recordId: number): string {
  return `${typeKey}-${recordId}@${INBOX_DOMAIN}`;
}

/**
 * Разобрать виртуальный адрес записи. Домен ДОЛЖЕН совпадать с INBOX_DOMAIN,
 * typeKey — [a-z_]+, id — число. Иначе (обычный адрес/мусор) — null.
 */
export function parseRecordAddress(
  email: string
): { typeKey: string; recordId: number } | null {
  const match = ADDRESS_RE.exec(email.trim().toLowerCase());
  if (!match) return null;
  const typeKey = match[1];
  const idRaw = match[2];
  const domain = match[3];
  if (!typeKey || !idRaw || domain !== INBOX_DOMAIN.toLowerCase()) return null;
  const recordId = Number(idRaw);
  if (!Number.isInteger(recordId) || recordId <= 0) return null;
  return { typeKey, recordId };
}

// ─── Входящее письмо в ленту записи ─────────────────────────────────────────────

/** Входящее письмо для записи (минимум, нужный для ленты). */
export interface RecordInboundMessage {
  subject?: string;
  text: string;
  from: { name?: string; email: string };
}

/**
 * Кому слать уведомление о входящем письме по записи: все исполнители
 * (record_assignees role='assignee'); если их нет — автор записи (author_id).
 * Пустой список — если запись без исполнителей и без автора.
 */
async function inboundNotifyRecipients(
  client: pg.PoolClient,
  recordId: number
): Promise<number[]> {
  const assignees = (
    await client.query(
      `SELECT DISTINCT user_id AS "userId"
         FROM record_assignees
        WHERE record_id = $1 AND role = 'assignee'`,
      [recordId]
    )
  ).rows as { userId: number }[];
  if (assignees.length) return assignees.map((r) => r.userId);

  const author = (
    await client.query('SELECT author_id AS "authorId" FROM records WHERE id = $1', [recordId])
  ).rows[0] as { authorId: number | null } | undefined;
  return author?.authorId != null ? [author.authorId] : [];
}

/** Текст уведомления о новом письме: с темой, если она есть. */
function inboundNotifyText(subject?: string): string {
  const trimmed = subject?.trim();
  return trimmed ? `Новое письмо: ${trimmed}` : 'Новое письмо по записи';
}

/**
 * Вставить входящее письмо в ленту записи (record_actions).
 * Паттерн перенят из channels/inbound.ts#appendAction: type='email',
 * direction='in', channel='email', text=тело, payload {subject, from}.
 * author_id=null (системное входящее), created_at=now() (дефолт колонки).
 *
 * Дополнительно создаёт уведомления type='email' получателям записи
 * (исполнители, иначе автор) — атомарно в той же транзакции.
 * Возвращает id созданного действия.
 */
export async function appendInboundToRecord(
  client: pg.PoolClient,
  acc: number,
  recordId: number,
  msg: RecordInboundMessage,
  opts?: { asComment?: boolean }
): Promise<number> {
  const from: InboundFrom = { email: msg.from.email };
  if (msg.from.name) from.name = msg.from.name;
  const payload = { subject: msg.subject ?? null, from };
  // Привязка может просить класть тело комментарием: в ленте это тот же текст,
  // но в фильтрах и хронике он проходит как комментарий, а не как письмо.
  const type = opts?.asComment === true ? 'comment' : 'email';
  const row = (
    await client.query(
      `INSERT INTO record_actions (record_id, author_id, type, direction, channel, text, payload)
       VALUES ($1, NULL, $4, 'in', 'email', $2, $3::jsonb)
       RETURNING id`,
      [recordId, msg.text, JSON.stringify(payload), type]
    )
  ).rows[0] as { id: number } | undefined;
  if (!row) throw Object.assign(new Error('Не удалось добавить письмо в ленту записи'), { status: 500 });

  const recipients = await inboundNotifyRecipients(client, recordId);
  await notifyMany(acc, recipients, 'email', inboundNotifyText(msg.subject), recordId, client);

  return Number(row.id);
}

// ─── Fallback-распознавание записи по теме письма ──────────────────────────────

/*
 * Тег записи в теме — только «[#номер]».
 *
 * Было: четыре образца, включая голое «#123» и «TASK-123». Письмо «Счёт #12345»
 * уходило в ленту чужой записи 12345, а «TASK-190» — в запись 190, хотя TASK-n —
 * метка старой доски Backlog (data._backlogId), а не номер записи (см.
 * integrations/gitlab-refs.ts). Стало: номер записи система везде пишет как
 * «#номер» (интерфейс, упоминания, коммиты GitLab), а квадратные скобки делают
 * его тегом, а не числом из текста. До девяти цифр — как в ссылках GitLab.
 */
const SUBJECT_TAG_RE = /\[#(\d{1,9})\]/;

/** Номер записи из тега «[#номер]» в теме письма; нет тега — null. */
export function parseSubjectRecordTag(subject?: string): number | null {
  const match = SUBJECT_TAG_RE.exec(subject ?? '');
  const id = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// ─── Единый резолвинг входящего письма в запись ─────────────────────────────────

/** Куда направить входящее письмо: id записи и (опц.) ключ её типа. */
export interface InboundTarget {
  recordId: number;
  typeKey?: string;
  /** Класть тело письма комментарием, а не письмом в ленте (config привязки). */
  asComment?: boolean;
  /** Авто-ответ привязки, если он настроен: ставится в очередь после приёма. */
  autoReply?: { bindingId: number; bindingAddress: string; config: AutoReplyConfig };
}

/**
 * Проверить, что запись принадлежит аккаунту. Если задан typeKey — сверить и тип
 * (object_types.key). Возвращает ключ типа записи или null (нет/чужая/не тот тип).
 */
async function findOwnedRecordType(
  acc: number,
  recordId: number,
  typeKey?: string
): Promise<string | null> {
  if (typeKey) {
    const row = (await pool.query(
      `SELECT ot.key AS "typeKey" FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id=$1 AND r.account_id=$2 AND ot.key=$3`,
      [recordId, acc, typeKey]
    )).rows[0] as { typeKey: string } | undefined;
    return row ? row.typeKey : null;
  }
  const row = (await pool.query(
    `SELECT ot.key AS "typeKey" FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2`,
    [recordId, acc]
  )).rows[0] as { typeKey: string } | undefined;
  return row ? row.typeKey : null;
}

/**
 * Определить запись-получателя входящего письма по адресу и (fallback) теме.
 * Порядок:
 *   1) виртуальный адрес записи `{typeKey}-{id}@INBOX_DOMAIN` (parseRecordAddress);
 *   2) произвольная email-привязка (resolveBinding);
 *   3) тег «[#номер]» в теме письма (parseSubjectRecordTag).
 * На каждом шаге проверяется принадлежность записи аккаунту. Иначе — null.
 */
export async function resolveInboundTarget(
  address: string,
  subject?: string,
  sender?: string
): Promise<InboundTarget | null> {
  const acc = await accountId();

  // 1) Адресная маршрутизация на запись по виртуальному адресу.
  const parsed = parseRecordAddress(address);
  if (parsed) {
    const typeKey = await findOwnedRecordType(acc, parsed.recordId, parsed.typeKey);
    if (typeKey) return { recordId: parsed.recordId, typeKey };
  }

  // 2) Произвольная email-привязка (адрес → запись). Отправитель нужен для
  //    белого списка привязки: чужое письмо на этот адрес не маршрутизируется.
  const bound = await resolveBinding(address, sender);
  if (bound) {
    const typeKey = await findOwnedRecordType(acc, bound.recordId);
    if (typeKey) {
      return {
        recordId: bound.recordId,
        typeKey,
        asComment: bound.asComment,
        ...(bound.autoReply
          ? {
            autoReply: {
              bindingId: bound.bindingId,
              bindingAddress: bound.address,
              config: bound.autoReply,
            },
          }
          : {}),
      };
    }
  }

  // 3) Fallback: тег записи «[#номер]» в теме письма.
  const subjectId = parseSubjectRecordTag(subject);
  if (subjectId != null) {
    const typeKey = await findOwnedRecordType(acc, subjectId);
    if (typeKey) return { recordId: subjectId, typeKey };
  }

  return null;
}
