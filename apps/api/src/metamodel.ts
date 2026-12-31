import { DEFAULT_TIMEZONE, isValidTimezone } from '@avateam/shared';
import { pool, currentAccountId } from './db.js';

export interface FieldRow { id: number; key: string; name: string; type: string; options: any; set_name: string; position: number; }
export interface StatusRow {
  id: number; key: string; name: string; color: string; active: boolean; is_initial: boolean; position: number;
  time_limit_minutes: number | null; wip_limit: number | null;
  /** Архивный: у записей остаётся, для выбора не предлагается (0187, жучок №116). */
  archived?: boolean;
}
export interface ObjectType {
  id: number; key: string; name: string; base: string;
  status_set_id: number | null; fields: FieldRow[]; statuses: StatusRow[];
}

let cachedAccountId: number | null = null;
export async function accountId(): Promise<number> {
  // Multi-tenant: в HTTP-запросе аккаунт берётся из ALS-контекста (per-request).
  // Вне запроса (воркер/seed) — кэш первого аккаунта (фон работает по аккаунту 1).
  const ctx = currentAccountId();
  if (ctx != null) return ctx;
  if (cachedAccountId != null) return cachedAccountId;
  const r = await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1');
  if (!r.rowCount) throw new Error('Нет аккаунта — запустите seed');
  cachedAccountId = r.rows[0].id as number;
  return cachedAccountId;
}

/**
 * Часовой пояс аккаунта: в нём считаются «сегодня» и время суток в расписаниях.
 * Кэш короткий и по аккаунту — пояс меняют раз в жизни, а спрашивают часто.
 * Неизвестный пояс (опечатка в БД) не должен ронять расчёт — падаем на UTC.
 */
const tzCache = new Map<number, { tz: string; at: number }>();
const TZ_CACHE_MS = 60_000;

export async function accountTimezone(): Promise<string> {
  const acc = await accountId();
  const cached = tzCache.get(acc);
  if (cached && Date.now() - cached.at < TZ_CACHE_MS) return cached.tz;

  const row = (await pool.query(
    'SELECT timezone FROM accounts WHERE id = $1', [acc]
  )).rows[0] as { timezone: string | null } | undefined;
  const raw = (row?.timezone ?? '').trim();
  const tz = raw && isValidTimezone(raw) ? raw : DEFAULT_TIMEZONE;
  tzCache.set(acc, { tz, at: Date.now() });
  return tz;
}

/** Сбросить кэш пояса (после смены в настройках). */
export function forgetTimezoneCache(): void {
  tzCache.clear();
}

export async function listObjectTypes(): Promise<
  { id: number; key: string; name: string; base: string; icon: string | null }[]
> {
  const acc = await accountId();
  // icon задаётся миграциями и конструктором типов, но наружу не отдавался —
  // и интерфейс рисовал «Обращение» общим кубиком вместо заданного значка.
  return (await pool.query(
    'SELECT id, key, name, base, icon FROM object_types WHERE account_id=$1 ORDER BY position, id', [acc]
  )).rows;
}

export async function getObjectTypeByKey(key: string): Promise<ObjectType | null> {
  const acc = await accountId();
  const ot = (await pool.query(
    'SELECT id, key, name, base, status_set_id FROM object_types WHERE account_id=$1 AND key=$2', [acc, key]
  )).rows[0];
  if (!ot) return null;
  const fields = (await pool.query(
    'SELECT id, key, name, type, options, set_name, position FROM fields WHERE object_type_id=$1 ORDER BY position, id', [ot.id]
  )).rows as FieldRow[];
  const resolvedFields = await resolveDirectoryFields(acc, fields);
  const statuses = ot.status_set_id
    ? ((await pool.query(
        'SELECT id, key, name, color, active, is_initial, position, time_limit_minutes, wip_limit, outcome, archived FROM statuses WHERE status_set_id=$1 ORDER BY position, id', [ot.status_set_id]
      )).rows as StatusRow[])
    : [];
  return { ...ot, fields: resolvedFields, statuses };
}

/** Прочитать положительный directoryId из options поля; иначе null. */
export function directoryIdOf(options: unknown): number | null {
  if (!options || typeof options !== 'object') return null;
  const raw = (options as Record<string, unknown>).directoryId;
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

/**
 * Подмешать значения справочника в list/multilist-поля, у которых задан
 * options.directoryId. Возвращает НОВЫЙ массив полей (исходные не мутируются):
 * для таких полей options.values = значения справочника (ORDER BY position,id),
 * плюс options.directoryValues с цветами для потребителей, которым нужны цвета.
 * Поля без directoryId возвращаются как есть.
 */
async function resolveDirectoryFields(acc: number, fields: FieldRow[]): Promise<FieldRow[]> {
  // Собираем уникальные directoryId, ограничивая аккаунтом (изоляция от чужих справочников).
  const ids = [...new Set(fields.map((f) => directoryIdOf(f.options)).filter((id): id is number => id != null))];
  if (!ids.length) return fields;

  const rows = (await pool.query(
    `SELECT dv.directory_id AS "directoryId", dv.value, dv.color
       FROM directory_values dv
       JOIN directories d ON d.id = dv.directory_id
      WHERE d.account_id=$1 AND dv.directory_id = ANY($2::bigint[])
      ORDER BY dv.position, dv.id`,
    [acc, ids]
  )).rows as { directoryId: number; value: string; color: string | null }[];

  const byDir = new Map<number, { value: string; color: string | null }[]>();
  for (const r of rows) {
    const dirId = Number(r.directoryId);
    const list = byDir.get(dirId) ?? [];
    list.push({ value: r.value, color: r.color });
    byDir.set(dirId, list);
  }

  return fields.map((f) => {
    const dirId = directoryIdOf(f.options);
    if (dirId == null) return f;
    const values = byDir.get(dirId) ?? [];
    return {
      ...f,
      options: {
        ...(f.options as Record<string, unknown>),
        values: values.map((v) => v.value),
        directoryValues: values
      }
    };
  });
}

export function initialStatus(ot: ObjectType): StatusRow | null {
  return ot.statuses.find((s) => s.is_initial) ?? ot.statuses[0] ?? null;
}
export function statusByKey(ot: ObjectType, key: string): StatusRow | null {
  return ot.statuses.find((s) => s.key === key) ?? null;
}
