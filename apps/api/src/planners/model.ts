import { pool, bypassQuery, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { createRecord } from '../records.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { shiftDate, type RecordCreate } from '@avateam/shared';
import { log } from '../logger.js';

/** Дочерний логгер модуля планировщиков. */
const lg = log('planners');

// «Планировщики» (Planners): сохранённые правила автосоздания записей по расписанию.
// Всё скоупится текущим аккаунтом (accountId()). Свип исполняет worker (tickPlanners).
//
// Идея сдвига даты по freq/interval переиспользована из records.ts (spawnRecurringCopy):
// daily=+N дн, weekly=+7N дн, monthly=+N мес — через UTC-арифметику Date.

// ─────────────────────────────────────────────────────────────────────────
// Типы
// ─────────────────────────────────────────────────────────────────────────

export type PlannerFreq = 'daily' | 'weekly' | 'monthly';

/** Расписание правила: с какой частотой и с каким интервалом запускать. */
export interface PlannerSchedule {
  freq: PlannerFreq;
  interval: number;
}

/** Шаблон будущей записи. objectTypeKey не хранится здесь — берётся из object_type_id. */
export interface PlannerTemplate {
  title?: string;
  data?: Record<string, unknown>;
  assigneeIds?: number[];
  teamId?: number | null;
  /** Сдвиг срока (dueAt = момент создания + N дней). null/не задан — без срока. */
  dueOffsetDays?: number | null;
}

/** Строка планировщика для отдачи наружу (camelCase). */
export interface Planner {
  id: number;
  name: string;
  objectTypeId: number;
  objectTypeKey: string;
  objectTypeName: string;
  template: PlannerTemplate;
  schedule: PlannerSchedule;
  nextRunAt: string;
  lastRunAt: string | null;
  retryAt: string | null;
  lastFailedAt: string | null;
  failedAttempts: number;
  isActive: boolean;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Тело создания планировщика. */
export interface PlannerCreate {
  name: string;
  objectTypeKey: string;
  template?: PlannerTemplate;
  schedule: PlannerSchedule;
  /** Первый запуск; не задан — now (свип подхватит на ближайшем тике). */
  nextRunAt?: string;
  isActive?: boolean;
  createdBy?: number | null;
}

/** Частичный патч планировщика. */
export interface PlannerPatch {
  name?: string;
  objectTypeKey?: string;
  template?: PlannerTemplate;
  schedule?: PlannerSchedule;
  nextRunAt?: string;
  isActive?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// Валидация и нормализация
// ─────────────────────────────────────────────────────────────────────────

const VALID_FREQ: ReadonlySet<PlannerFreq> = new Set<PlannerFreq>(['daily', 'weekly', 'monthly']);
const MAX_DUE_OFFSET_DAYS = 3650; // защитный потолок (~10 лет)

/** Бросить 400 с понятным для UI сообщением. */
function bad(message: string): never {
  throw Object.assign(new Error(message), { status: 400 });
}

/** Валидирует и нормализует расписание (freq из whitelist, interval — целое >=1). */
function normalizeSchedule(raw: unknown): PlannerSchedule {
  if (!raw || typeof raw !== 'object') bad('Нужно расписание');
  const r = raw as Record<string, unknown>;
  const freq = r.freq;
  if (typeof freq !== 'string' || !VALID_FREQ.has(freq as PlannerFreq)) {
    bad('Частота должна быть daily, weekly или monthly');
  }
  const intervalRaw = r.interval;
  const interval = typeof intervalRaw === 'number' ? Math.trunc(intervalRaw) : NaN;
  if (!Number.isFinite(interval) || interval < 1) {
    bad('Интервал должен быть целым числом не меньше 1');
  }
  return { freq: freq as PlannerFreq, interval };
}

/** Валидирует и нормализует шаблон будущей записи (без objectTypeKey). */
function normalizeTemplate(raw: unknown): PlannerTemplate {
  if (raw == null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) bad('Шаблон должен быть объектом');
  const r = raw as Record<string, unknown>;

  const template: PlannerTemplate = {};
  if (r.title !== undefined) {
    if (typeof r.title !== 'string') bad('Заголовок шаблона должен быть строкой');
    template.title = r.title;
  }
  if (r.data !== undefined) {
    if (typeof r.data !== 'object' || r.data === null || Array.isArray(r.data)) {
      bad('Данные шаблона должны быть объектом');
    }
    template.data = r.data as Record<string, unknown>;
  }
  if (r.assigneeIds !== undefined) {
    if (!Array.isArray(r.assigneeIds) || !r.assigneeIds.every((x) => Number.isInteger(x))) {
      bad('assigneeIds должны быть массивом целых');
    }
    template.assigneeIds = r.assigneeIds as number[];
  }
  if (r.teamId !== undefined && r.teamId !== null) {
    if (!Number.isInteger(r.teamId)) bad('teamId должен быть целым');
    template.teamId = r.teamId as number;
  } else if (r.teamId === null) {
    template.teamId = null;
  }
  if (r.dueOffsetDays !== undefined && r.dueOffsetDays !== null) {
    const days = Number(r.dueOffsetDays);
    if (!Number.isFinite(days) || days < 0 || days > MAX_DUE_OFFSET_DAYS) {
      bad('dueOffsetDays должен быть числом от 0 до ' + MAX_DUE_OFFSET_DAYS);
    }
    template.dueOffsetDays = Math.trunc(days);
  }
  return template;
}

/** id типа объекта по ключу в текущем аккаунте; бросает 400, если не найден. */
async function objectTypeIdByKey(acc: number, key: string): Promise<number> {
  const row = (await pool.query(
    'SELECT id FROM object_types WHERE account_id=$1 AND key=$2',
    [acc, key]
  )).rows[0] as { id: number } | undefined;
  if (!row) bad(`Тип объекта «${key}» не найден`);
  return row.id;
}

/** Проверить, что assigneeIds/teamId шаблона существуют в аккаунте — иначе
 *  createRecord упал бы на FK прямо в свипе. Бросает 400 при «висячей» ссылке. */
async function validateTemplateRefs(acc: number, template: PlannerTemplate): Promise<void> {
  const ids = template.assigneeIds ?? [];
  if (ids.length) {
    const found = (await pool.query(
      'SELECT count(*)::int AS n FROM users WHERE account_id=$1 AND id = ANY($2::bigint[])',
      [acc, ids]
    )).rows[0].n as number;
    if (found !== new Set(ids).size) bad('Один или несколько assigneeIds шаблона не найдены');
  }
  if (template.teamId != null) {
    const ok = (await pool.query(
      'SELECT 1 FROM teams WHERE account_id=$1 AND id=$2', [acc, template.teamId]
    )).rowCount;
    if (!ok) bad('teamId шаблона не найден');
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Чтение / CRUD
// ─────────────────────────────────────────────────────────────────────────

const SELECT_PLANNER = `
  SELECT p.id, p.name, p.object_type_id AS "objectTypeId",
         ot.key AS "objectTypeKey", ot.name AS "objectTypeName",
         p.template, p.schedule,
         p.next_run_at AS "nextRunAt", p.last_run_at AS "lastRunAt",
         p.retry_at AS "retryAt", p.last_failed_at AS "lastFailedAt", p.failed_attempts AS "failedAttempts",
         p.is_active AS "isActive", p.created_by AS "createdBy",
         p.created_at AS "createdAt", p.updated_at AS "updatedAt"
    FROM planners p
    JOIN object_types ot ON ot.id = p.object_type_id
`;

/** Список планировщиков аккаунта (свежие сверху). */
export async function listPlanners(): Promise<Planner[]> {
  const acc = await accountId();
  return (await pool.query(
    `${SELECT_PLANNER} WHERE p.account_id=$1 ORDER BY p.id DESC`,
    [acc]
  )).rows as Planner[];
}

/** Прочитать один планировщик аккаунта; null если нет. */
async function getPlanner(acc: number, id: number): Promise<Planner | null> {
  const row = (await pool.query(
    `${SELECT_PLANNER} WHERE p.account_id=$1 AND p.id=$2`,
    [acc, id]
  )).rows[0] as Planner | undefined;
  return row ?? null;
}

/** Создать планировщик. Валидирует schedule и template; тип объекта — из ключа. */
export async function createPlanner(input: PlannerCreate): Promise<Planner> {
  const acc = await accountId();
  const name = input.name?.trim();
  if (!name) bad('Нужно название планировщика');

  const objectTypeId = await objectTypeIdByKey(acc, input.objectTypeKey);
  const schedule = normalizeSchedule(input.schedule);
  const template = normalizeTemplate(input.template);
  await validateTemplateRefs(acc, template);
  const nextRunAt = input.nextRunAt ?? new Date().toISOString();

  const row = (await pool.query(
    `INSERT INTO planners
       (account_id, name, object_type_id, template, schedule, next_run_at, is_active, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [acc, name, objectTypeId, JSON.stringify(template), JSON.stringify(schedule),
     nextRunAt, input.isActive ?? true, input.createdBy ?? null]
  )).rows[0] as { id: number };

  const created = await getPlanner(acc, row.id);
  if (!created) throw new Error('Не удалось создать планировщик');
  return created;
}

/** Частично обновить планировщик. Валидирует переданные поля; бросает 404. */
export async function updatePlanner(id: number, patch: PlannerPatch): Promise<Planner> {
  const acc = await accountId();
  const current = await getPlanner(acc, id);
  if (!current) throw Object.assign(new Error('Планировщик не найден'), { status: 404 });

  const sets: string[] = [];
  const vals: unknown[] = [];

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) bad('Нужно название планировщика');
    vals.push(name);
    sets.push(`name=$${vals.length}`);
  }
  if (patch.objectTypeKey !== undefined) {
    const objectTypeId = await objectTypeIdByKey(acc, patch.objectTypeKey);
    vals.push(objectTypeId);
    sets.push(`object_type_id=$${vals.length}`);
  }
  if (patch.template !== undefined) {
    const tpl = normalizeTemplate(patch.template);
    await validateTemplateRefs(acc, tpl);
    vals.push(JSON.stringify(tpl));
    sets.push(`template=$${vals.length}`);
  }
  if (patch.schedule !== undefined) {
    vals.push(JSON.stringify(normalizeSchedule(patch.schedule)));
    sets.push(`schedule=$${vals.length}`);
  }
  if (patch.nextRunAt !== undefined) {
    vals.push(patch.nextRunAt);
    sets.push(`next_run_at=$${vals.length}`);
  }
  if (patch.isActive !== undefined) {
    vals.push(patch.isActive);
    sets.push(`is_active=$${vals.length}`);
  }
  if (!sets.length) bad('Нечего обновлять');

  sets.push('updated_at=now()', 'retry_at=NULL', 'last_failed_at=NULL', 'failed_attempts=0');
  vals.push(id, acc);
  await pool.query(
    `UPDATE planners SET ${sets.join(', ')} WHERE id=$${vals.length - 1} AND account_id=$${vals.length}`,
    vals
  );

  const updated = await getPlanner(acc, id);
  if (!updated) throw Object.assign(new Error('Планировщик не найден'), { status: 404 });
  return updated;
}

/** Удалить планировщик аккаунта; бросает 404, если не найден. */
export async function deletePlanner(id: number): Promise<void> {
  const acc = await accountId();
  const res = await pool.query(
    'DELETE FROM planners WHERE id=$1 AND account_id=$2', [id, acc]
  );
  if (!res.rowCount) throw Object.assign(new Error('Планировщик не найден'), { status: 404 });
}

// ─────────────────────────────────────────────────────────────────────────
// Создание записи из шаблона + сдвиг расписания
// ─────────────────────────────────────────────────────────────────────────

/** Сдвинуть дату по расписанию. Тонкая обёртка над общим shiftDate (@avateam/shared). */
function shiftBySchedule(base: Date, s: PlannerSchedule): Date {
  return shiftDate(base, s.freq, s.interval);
}

/** Построить RecordCreate из шаблона планировщика (dueAt = now + dueOffsetDays). */
function buildRecordCreate(objectTypeKey: string, template: PlannerTemplate): RecordCreate {
  const input: RecordCreate = {
    objectTypeKey,
    title: template.title ?? '',
    data: template.data ?? {},
    assigneeIds: template.assigneeIds ?? [],
  };
  if (template.teamId !== undefined) input.teamId = template.teamId;
  if (template.dueOffsetDays != null) {
    const due = new Date();
    due.setUTCDate(due.getUTCDate() + template.dueOffsetDays);
    input.dueAt = due.toISOString();
  }
  return input;
}

/**
 * Запустить планировщик немедленно (создать запись из шаблона), НЕ сдвигая
 * расписание и НЕ трогая next_run_at. Ручное действие из UI. Бросает 404.
 */
export async function runPlannerNow(id: number): Promise<{ recordId: number }> {
  const acc = await accountId();
  const planner = await getPlanner(acc, id);
  if (!planner) throw Object.assign(new Error('Планировщик не найден'), { status: 404 });

  const input = buildRecordCreate(planner.objectTypeKey, planner.template);
  const record = await createRecord(input, planner.createdBy ?? null);
  return { recordId: record.id as number };
}

// ─────────────────────────────────────────────────────────────────────────
// Свип worker: tickPlanners
// ─────────────────────────────────────────────────────────────────────────

const TICK_BATCH_LIMIT = 100;

/** Строка-кандидат свипа (per-account_id, как reminderTick/slaTick). */
interface PlannerDueRow {
  id: number;
  account_id: number;
  object_type_key: string;
  template: PlannerTemplate;
  schedule: PlannerSchedule;
  next_run_at: Date;
  expected_at: string;
  revision: string;
  created_by: number | null;
}

// Сравниваем точные значения PostgreSQL. Приведение к JS Date потеряло бы микросекунды.
const dueVersion = `id=$1 AND account_id=$2 AND is_active
  AND next_run_at=$3::timestamptz AND updated_at=$4::timestamptz
  AND next_run_at<=now() AND (retry_at IS NULL OR retry_at<=now())`;

export async function runDuePlanner(row: PlannerDueRow): Promise<boolean> {
  const version = [row.id, row.account_id, row.expected_at, row.revision];
  const stale = new Error('Планировщик изменён или срок уже обработан');
  try {
    const next = shiftBySchedule(new Date(row.next_run_at), row.schedule);
    const input: CreationRecord = buildRecordCreate(row.object_type_key, row.template ?? {});
    input[finishRecordCreation] = async (client) => {
      // Тот же COMMIT, что у записи и события. При проигрыше гонки откатятся все три изменения.
      const result = await client.query(
        `UPDATE planners SET next_run_at=$5, last_run_at=now(), updated_at=now(),
                retry_at=NULL, last_failed_at=NULL, failed_attempts=0
          WHERE ${dueVersion}`, [...version, next.toISOString()],
      );
      if (!result.rowCount) throw stale;
    };
    await createRecord(input, row.created_by ?? null);
    return true;
  } catch (err) {
    if (err === stale) return false;
    const failed = await pool.query(
      `UPDATE planners SET retry_at=now()+interval '60 seconds', last_failed_at=now(),
              failed_attempts=failed_attempts+1 WHERE ${dueVersion}`, version,
    );
    lg.error({ err, plannerId: row.id, retry: Boolean(failed.rowCount) }, 'planner create failed');
    return false;
  }
}

/**
 * Один проход свипа планировщиков. Берёт активные правила, у которых наступил
 * next_run_at, для каждого создаёт запись из шаблона (createRecord) и сдвигает
 * next_run_at по schedule (от текущего next_run_at, как spawnRecurringCopy),
 * проставляет last_run_at=now().
 *
 * Best-effort: каждое правило в своём try/catch, весь проход обёрнут в try/catch,
 * НЕ бросает (по образцу reminderTick/slaTick). Логирует счётчик как slaTick.
 */
export async function tickPlanners(): Promise<void> {
  try {
    // Cross-account опрос (bypass); обработка каждого правила — в контексте его аккаунта.
    const due = (await bypassQuery(
      `SELECT p.id, p.account_id, ot.key AS object_type_key,
              p.template, p.schedule, p.next_run_at, p.created_by,
              p.next_run_at::text AS expected_at, p.updated_at::text AS revision
         FROM planners p
         JOIN object_types ot ON ot.id = p.object_type_id
        WHERE p.is_active = TRUE
          AND p.next_run_at <= now()
          AND (p.retry_at IS NULL OR p.retry_at <= now())
        ORDER BY p.next_run_at
        LIMIT $1`,
      [TICK_BATCH_LIMIT]
    )).rows as PlannerDueRow[];

    let fired = 0;
    for (const row of due) {
      try {
        if (await runWithAccount(row.account_id, () => runDuePlanner(row))) fired += 1;
      } catch (err) {
        lg.error({ err, accountId: row.account_id, plannerId: row.id }, 'planner tick failed');
      }
    }

    if (fired) {
      lg.info(`${fired} записей создано по расписанию`);
    }
  } catch (err) {
    lg.error({ err }, 'tick failed');
  }
}
