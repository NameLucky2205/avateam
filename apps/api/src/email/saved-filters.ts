// Сохранённые фильтры почты: хранение именованных наборов условий.
//
// Фильтр личный: выборка и изменение всегда ограничены парой «аккаунт +
// владелец», поэтому чужой фильтр нельзя ни увидеть, ни исправить, ни удалить —
// даже зная его номер.
//
// Условия лежат единым jsonb и проверяются схемой на входе: что пришло из
// браузера, доверия не заслуживает, а «поле как поле» в базе потом превращается
// в неверный отбор.

import { z } from 'zod';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { t } from '@avateam/shared';

export const FOLDER_KEYS = ['inbox', 'sent', 'drafts', 'starred', 'archive', 'trash'] as const;
export const PERIODS = ['any', 'today', 'week', 'month', 'year', 'range'] as const;

const MAX_NAME = 60;
const MAX_TERM = 200;
const MAX_FILTERS = 50;

/** Ящик: null — все, 'unassigned' — письма без ящика, число — конкретный. */
const accountScope = z.union([z.literal('unassigned'), z.number().int().positive(), z.null()]);

export const conditionsSchema = z.object({
  folder: z.enum(FOLDER_KEYS).default('inbox'),
  account: accountScope.default(null),
  labelName: z.string().trim().max(MAX_TERM).nullable().default(null),
  from: z.string().trim().max(MAX_TERM).default(''),
  subject: z.string().trim().max(MAX_TERM).default(''),
  query: z.string().trim().max(MAX_TERM).default(''),
  unreadOnly: z.boolean().default(false),
  withAttachments: z.boolean().default(false),
  starredOnly: z.boolean().default(false),
  period: z.enum(PERIODS).default('any'),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
}).strip();

export type MailFilterConditions = z.infer<typeof conditionsSchema>;

export const filterInputSchema = z.object({
  name: z.string().trim().min(1, 'Название фильтра обязательно').max(MAX_NAME),
  conditions: conditionsSchema,
});

export type MailFilterInput = z.infer<typeof filterInputSchema>;

export interface SavedMailFilter {
  id: number;
  name: string;
  conditions: MailFilterConditions;
}

interface FilterRow {
  id: number;
  name: string;
  conditions: unknown;
}

/**
 * Привести строку БД к фильтру. Условия читаем через ту же схему: набор условий
 * со временем меняется, и старая запись без нового поля должна открываться, а не
 * ронять список фильтров.
 */
function toFilter(row: FilterRow): SavedMailFilter {
  const parsed = conditionsSchema.safeParse(row.conditions ?? {});
  return {
    id: Number(row.id),
    name: row.name,
    conditions: parsed.success ? parsed.data : conditionsSchema.parse({}),
  };
}

export async function listMailFilters(userId: number): Promise<SavedMailFilter[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, name, conditions FROM mail_filters
      WHERE account_id=$1 AND user_id=$2
      ORDER BY sort_order, id`,
    [acc, userId]
  )).rows as FilterRow[];
  return rows.map(toFilter);
}

export async function createMailFilter(userId: number, input: MailFilterInput): Promise<SavedMailFilter> {
  const acc = await accountId();

  // Проверку предела делаем ВНУТРИ вставки: отдельный COUNT до INSERT обходится
  // пачкой одновременных запросов — каждый увидел бы «ещё есть место».
  const row = (await pool.query(
    `INSERT INTO mail_filters (account_id, user_id, name, conditions, sort_order)
     SELECT $1, $2, $3, $4::jsonb,
            COALESCE((SELECT MAX(sort_order)+1 FROM mail_filters WHERE account_id=$1 AND user_id=$2), 0)
      WHERE (SELECT COUNT(*) FROM mail_filters WHERE account_id=$1 AND user_id=$2) < $5
     RETURNING id, name, conditions`,
    [acc, userId, input.name, JSON.stringify(input.conditions), MAX_FILTERS]
  )).rows[0] as FilterRow | undefined;

  if (!row) {
    throw Object.assign(
      new Error(t('Больше {v0} фильтров хранить нельзя — удалите ненужные', { v0: MAX_FILTERS })),
      { status: 400 },
    );
  }
  return toFilter(row);
}

/** Изменить фильтр. null — фильтра нет или он чужой (различать эти случаи незачем). */
export async function updateMailFilter(
  userId: number, id: number, input: MailFilterInput
): Promise<SavedMailFilter | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `UPDATE mail_filters
        SET name=$4, conditions=$5::jsonb, updated_at=now()
      WHERE id=$3 AND account_id=$1 AND user_id=$2
      RETURNING id, name, conditions`,
    [acc, userId, id, input.name, JSON.stringify(input.conditions)]
  )).rows[0] as FilterRow | undefined;
  return row ? toFilter(row) : null;
}

export async function deleteMailFilter(userId: number, id: number): Promise<boolean> {
  const acc = await accountId();
  const res = await pool.query(
    'DELETE FROM mail_filters WHERE id=$3 AND account_id=$1 AND user_id=$2',
    [acc, userId, id]
  );
  return (res.rowCount ?? 0) > 0;
}
