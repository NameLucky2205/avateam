// Модель «Метки данных» (Data Tags): конфиг меток + строки данных у записей +
// кэш агрегатов. Конфиг скоупится account_id (через accountId()), строки данных
// привязаны к записи и к действию ленты (record_actions type='data_tag').
//
// Все мутации строк идут в транзакции (tx): пишем действие ленты, строку метки,
// пересчитываем сводку (в JS, без динамического SQL) и эмитим доменное событие
// (transactional outbox). Типы событий метки (data_tag.entry.*) входят в общую
// таксономию DomainEventType (@avateam/shared/events).

import type pg from 'pg';
import { pool, tx, type Db } from '../db.js';
import { emit } from '../events.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { accountId } from '../metamodel.js';
import { isValidRecordDateString } from '../record-dates.js';
import { isRecordAuditor } from '../records/assignees.js';
import { assertMayChangeTask, viewerOfActor } from '../records/rights.js';
import { t } from '@avateam/shared';

// ─────────────────────────────────────────────────────────────────────────
// Типы
// ─────────────────────────────────────────────────────────────────────────

/** Определение подполя метки (совместимо с field-types). */
export interface DataTagField {
  key: string;
  label?: string;
  type: string;
  options?: Record<string, unknown>;
  required?: boolean;
}

/** Конфиг агрегата сводки. */
export interface SummarySpec {
  fn: 'sum' | 'avg' | 'min' | 'max' | 'count';
  field?: string;
  where?: Record<string, unknown>;
}

export type SummaryConfig = Record<string, SummarySpec>;

/** Строка конфига метки (как лежит в БД, id уже number из-за парсера bigint). */
export interface DataTag {
  id: number;
  key: string;
  name: string;
  color: string | null;
  icon: string | null;
  appliesTo: string[];
  fields: DataTagField[];
  summaryConfig: SummaryConfig;
  isActive: boolean;
}

/** Строка данных метки у записи. */
export interface DataTagEntry {
  id: number;
  dataTagId: number;
  recordId: number;
  actionId: number | null;
  values: Record<string, unknown>;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDataTagInput {
  name: string;
  color?: string;
  icon?: string;
  appliesTo?: string[];
  fields?: DataTagField[];
  summaryConfig?: SummaryConfig;
}

export interface UpdateDataTagPatch {
  name?: string;
  color?: string | null;
  icon?: string | null;
  appliesTo?: string[];
  fields?: DataTagField[];
  summaryConfig?: SummaryConfig;
  isActive?: boolean;
}

// Сырая строка data_tags из БД (snake_case колонки).
interface DataTagRow {
  id: number;
  key: string;
  name: string;
  color: string | null;
  icon: string | null;
  applies_to: string[];
  fields: DataTagField[];
  summary_config: SummaryConfig;
  is_active: boolean;
}

function mapTag(row: DataTagRow): DataTag {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    color: row.color,
    icon: row.icon,
    appliesTo: Array.isArray(row.applies_to) ? row.applies_to : [],
    fields: Array.isArray(row.fields) ? row.fields : [],
    summaryConfig: row.summary_config && typeof row.summary_config === 'object' ? row.summary_config : {},
    isActive: row.is_active,
  };
}

const TAG_COLUMNS =
  'id, key, name, color, icon, applies_to, fields, summary_config, is_active';

// ─────────────────────────────────────────────────────────────────────────
// Слугификация key (локальная копия паттерна из directories.ts)
// ─────────────────────────────────────────────────────────────────────────

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/**
 * Базовый слуг из имени. ВАЖНО: key метки используется в формулах calc как
 * идентификатор (`dataTag.<key>.<summary>`), поэтому только [a-z0-9_] (НЕ дефис —
 * дефис в формуле трактуется как минус) и не начинается с цифры.
 */
function slugify(name: string): string {
  let base = name
    .toLowerCase()
    .split('')
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (/^[0-9]/.test(base)) base = `tag_${base}`;
  return base || 'tag';
}

/** Уникальный для аккаунта key: слуг имени, при коллизии — с числовым суффиксом (через _). */
async function uniqueKey(acc: number, name: string): Promise<string> {
  const base = slugify(name).slice(0, 48);
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}_${i}`;
    const exists = (await pool.query(
      'SELECT 1 FROM data_tags WHERE account_id=$1 AND key=$2', [acc, candidate]
    )).rowCount;
    if (!exists) return candidate;
  }
  return `${base}_${Date.now()}`;
}

// ─────────────────────────────────────────────────────────────────────────
// Конфиг CRUD (account-scoped)
// ─────────────────────────────────────────────────────────────────────────

export async function listDataTags(): Promise<DataTag[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${TAG_COLUMNS} FROM data_tags WHERE account_id=$1 ORDER BY name, id`, [acc]
  )).rows as DataTagRow[];
  return rows.map(mapTag);
}

export async function getDataTag(id: number): Promise<DataTag | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT ${TAG_COLUMNS} FROM data_tags WHERE id=$1 AND account_id=$2`, [id, acc]
  )).rows[0] as DataTagRow | undefined;
  return row ? mapTag(row) : null;
}

const SUMMARY_FNS = new Set(['sum', 'avg', 'min', 'max', 'count']);

/** Валидация summary_config: только разрешённые fn и ограниченный where (защита от мусора/DoS). */
function validateSummaryConfig(cfg: SummaryConfig | undefined): void {
  if (cfg == null) return;
  if (typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw Object.assign(new Error('summaryConfig должен быть объектом'), { status: 400 });
  }
  if (Object.keys(cfg).length > 50) throw Object.assign(new Error('Слишком много сводок (макс. 50)'), { status: 400 });
  for (const [k, spec] of Object.entries(cfg)) {
    if (!spec || typeof spec !== 'object' || !SUMMARY_FNS.has(spec.fn)) {
      throw Object.assign(new Error(t('Недопустимая агрегатная функция в сводке «{v0}»', { v0: k })), { status: 400 });
    }
    if (spec.where && Object.keys(spec.where).length > 20) {
      throw Object.assign(new Error(t('Слишком много условий where в сводке «{v0}» (макс. 20)', { v0: k })), { status: 400 });
    }
  }
}

export async function createDataTag(input: CreateDataTagInput): Promise<DataTag> {
  const name = (input.name ?? '').trim();
  if (!name) throw Object.assign(new Error('Нужно название метки'), { status: 400 });
  validateSummaryConfig(input.summaryConfig);
  const acc = await accountId();
  const key = await uniqueKey(acc, name);
  const row = (await pool.query(
    `INSERT INTO data_tags (account_id, key, name, color, icon, applies_to, fields, summary_config)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING ${TAG_COLUMNS}`,
    [
      acc, key, name,
      input.color ?? null,
      input.icon ?? null,
      input.appliesTo ?? [],
      JSON.stringify(input.fields ?? []),
      JSON.stringify(input.summaryConfig ?? {}),
    ]
  )).rows[0] as DataTagRow | undefined;
  if (!row) throw new Error('Не удалось создать метку');
  return mapTag(row);
}

export async function updateDataTag(id: number, patch: UpdateDataTagPatch): Promise<DataTag> {
  const acc = await accountId();
  const sets: string[] = [];
  const params: unknown[] = [];

  const push = (col: string, value: unknown): void => {
    params.push(value);
    sets.push(`${col}=$${params.length}`);
  };

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name) throw Object.assign(new Error('Название метки не может быть пустым'), { status: 400 });
    push('name', name);
  }
  if (patch.color !== undefined) push('color', patch.color);
  if (patch.icon !== undefined) push('icon', patch.icon);
  if (patch.appliesTo !== undefined) push('applies_to', patch.appliesTo);
  if (patch.fields !== undefined) push('fields', JSON.stringify(patch.fields));
  if (patch.summaryConfig !== undefined) { validateSummaryConfig(patch.summaryConfig); push('summary_config', JSON.stringify(patch.summaryConfig)); }
  // Сводка лежит в кэше и пересчитывалась только при правке СТРОК данных.
  // Правка самой формулы (или списка подполей, на которые формула ссылается)
  // кэш не трогала — и записи бесконечно показывали результат прежней формулы
  // под прежними ключами. Пересчитываем ниже, после успешного UPDATE.
  const staleSummaries = patch.summaryConfig !== undefined || patch.fields !== undefined;
  if (patch.isActive !== undefined) push('is_active', patch.isActive);

  if (!sets.length) throw Object.assign(new Error('Нечего обновлять'), { status: 400 });
  sets.push('updated_at=now()');

  params.push(id, acc);
  const row = (await pool.query(
    `UPDATE data_tags SET ${sets.join(', ')}
       WHERE id=$${params.length - 1} AND account_id=$${params.length}
     RETURNING ${TAG_COLUMNS}`,
    params
  )).rows[0] as DataTagRow | undefined;
  if (!row) throw Object.assign(new Error('Метка не найдена'), { status: 404 });
  if (staleSummaries) await recomputeSummariesForTag(id);
  return mapTag(row);
}

/**
 * Пересчитать сводки метки у всех записей, где она есть. Каждая пара считается
 * своей транзакцией: правка формулы — операция редкая, а держать один длинный
 * транзакционный замок на все записи метки незачем.
 *
 * Записи берём и из строк данных, и из кэша сводок: если строки уже удалены,
 * в кэше осталась сводка по прежней формуле — её тоже надо привести в порядок.
 */
export async function recomputeSummariesForTag(dataTagId: number): Promise<number> {
  const rows = (await pool.query(
    `SELECT record_id FROM data_tag_entries WHERE data_tag_id = $1
      UNION
     SELECT record_id FROM data_tag_summaries WHERE data_tag_id = $1
      ORDER BY record_id`,
    [dataTagId]
  )).rows as { record_id: number }[];

  for (const r of rows) {
    await tx((c) => recomputeSummary(c, dataTagId, Number(r.record_id)));
  }
  return rows.length;
}

export async function deleteDataTag(id: number): Promise<void> {
  const acc = await accountId();
  const r = await pool.query('DELETE FROM data_tags WHERE id=$1 AND account_id=$2', [id, acc]);
  if (!r.rowCount) throw Object.assign(new Error('Метка не найдена'), { status: 404 });
}

// ─────────────────────────────────────────────────────────────────────────
// Валидация значений против fields метки
// ─────────────────────────────────────────────────────────────────────────

const NUMERIC_TYPES = new Set(['number', 'money']);
const STRING_TYPES = new Set(['string', 'text', 'phone', 'email']);

/** Достать числовую часть значения (число или объект { amount, currency }). */
function numericPart(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object') {
    const amount = (value as Record<string, unknown>).amount;
    if (typeof amount === 'number' && Number.isFinite(amount)) return amount;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Допустимые значения list/select из options.values (массив строк). */
function allowedValues(field: DataTagField): string[] | null {
  const raw = field.options?.values;
  if (Array.isArray(raw)) return raw.map((v) => String(v));
  return null;
}

/**
 * Базовая валидация `values` против `fields` метки. Бросает Error со status:400
 * при нарушении: пропущено required-поле или тип значения не соответствует.
 */
function validateValues(fields: DataTagField[], values: Record<string, unknown>): void {
  const fail = (msg: string): never => {
    throw Object.assign(new Error(msg), { status: 400 });
  };

  for (const field of fields) {
    const present = field.key in values;
    const value = values[field.key];
    const empty = !present || value === null || value === undefined || value === '';

    if (field.required && empty) fail(`Поле «${field.label ?? field.key}» обязательно`);
    if (empty) continue;

    if (NUMERIC_TYPES.has(field.type)) {
      if (numericPart(value) === null) fail(`Поле «${field.label ?? field.key}» должно быть числом`);
    } else if (field.type === 'date' || field.type === 'datetime') {
      if (typeof value !== 'string' || value.trim() === '' || !isValidRecordDateString(value)) {
        fail(`Поле «${field.label ?? field.key}» должно быть датой`);
      }
    } else if (field.type === 'list' || field.type === 'select') {
      const allowed = allowedValues(field);
      if (allowed && !allowed.includes(String(value))) {
        fail(`Недопустимое значение поля «${field.label ?? field.key}»`);
      }
    } else if (field.type === 'checkbox') {
      // Симметрично validateFieldData записей: тип значения должен соответствовать.
      if (typeof value !== 'boolean') fail(`Поле «${field.label ?? field.key}» должно быть значением да/нет`);
    } else if (field.type === 'multilist') {
      if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) {
        fail(`Поле «${field.label ?? field.key}» должно быть набором значений`);
      }
      const allowed = allowedValues(field);
      if (allowed && (value as string[]).some((x) => !allowed.includes(x))) {
        fail(`Недопустимое значение поля «${field.label ?? field.key}»`);
      }
    } else if (STRING_TYPES.has(field.type)) {
      if (typeof value !== 'string') fail(`Поле «${field.label ?? field.key}» должно быть строкой`);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Сводка (агрегаты): расчёт в JS, кэш в data_tag_summaries
// ─────────────────────────────────────────────────────────────────────────

/** Совпадает ли строка values с фильтром where (равенство по каждому ключу). */
function matchesWhere(values: Record<string, unknown>, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (values[k] !== v) return false;
  }
  return true;
}

/** Применить агрегатную функцию к набору значений строк (already-filtered). */
function aggregate(spec: SummarySpec, rows: Record<string, unknown>[]): number {
  if (spec.fn === 'count') return rows.length;

  const nums = rows
    .map((r) => (spec.field ? numericPart(r[spec.field]) : null))
    .filter((n): n is number => n !== null);

  if (!nums.length) return 0;
  switch (spec.fn) {
    case 'sum': return nums.reduce((a, b) => a + b, 0);
    case 'avg': return nums.reduce((a, b) => a + b, 0) / nums.length;
    case 'min': return Math.min(...nums);
    case 'max': return Math.max(...nums);
    default: return 0;
  }
}

/**
 * Пересчитать сводку для (dataTagId, recordId): читает все строки данных, считает
 * агрегаты по summary_config метки и UPSERT'ит результат в data_tag_summaries.
 * Возвращает посчитанный объект сводки.
 */
export async function recomputeSummary(
  c: Db, dataTagId: number, recordId: number
): Promise<Record<string, number>> {
  // Сериализуем пересчёт сводки для пары (метка, запись): advisory-xact-lock держится
  // до конца транзакции, поэтому параллельные addEntry/updateEntry/deleteEntry не
  // посчитают сводку по неполному набору строк (гонка «потерянного entry»).
  await c.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [dataTagId, recordId]);

  const cfg = (await c.query(
    'SELECT summary_config FROM data_tags WHERE id=$1', [dataTagId]
  )).rows[0] as { summary_config: SummaryConfig } | undefined;
  const config: SummaryConfig = cfg?.summary_config && typeof cfg.summary_config === 'object'
    ? cfg.summary_config : {};

  const entries = (await c.query(
    'SELECT values FROM data_tag_entries WHERE data_tag_id=$1 AND record_id=$2',
    [dataTagId, recordId]
  )).rows as { values: Record<string, unknown> }[];
  const valueRows = entries.map((e) => (e.values && typeof e.values === 'object' ? e.values : {}));

  const summary: Record<string, number> = {};
  for (const [summaryKey, spec] of Object.entries(config)) {
    if (!spec || typeof spec !== 'object' || typeof spec.fn !== 'string') continue;
    const filtered = valueRows.filter((r) => matchesWhere(r, spec.where));
    summary[summaryKey] = aggregate(spec, filtered);
  }

  await c.query(
    `INSERT INTO data_tag_summaries (data_tag_id, record_id, summary, computed_at)
     VALUES ($1,$2,$3,now())
     ON CONFLICT (data_tag_id, record_id)
     DO UPDATE SET summary=EXCLUDED.summary, computed_at=now()`,
    [dataTagId, recordId, JSON.stringify(summary)]
  );
  return summary;
}

/**
 * Сводки записи по всем меткам, у которых она есть. Ключ результата — data_tags.key
 * (не id), чтобы это понадобилось calc-движку/фронту. Только текущий аккаунт.
 */
export async function getSummariesForRecord(
  recordId: number,
  db: Db = pool,
): Promise<Record<string, Record<string, number>>> {
  const acc = await accountId();
  const rows = (await db.query(
    `SELECT t.key AS tag_key, s.summary
       FROM data_tag_summaries s
       JOIN data_tags t ON t.id = s.data_tag_id
      WHERE s.record_id=$1 AND t.account_id=$2`,
    [recordId, acc]
  )).rows as { tag_key: string; summary: Record<string, number> }[];

  const result: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    result[row.tag_key] = row.summary && typeof row.summary === 'object' ? row.summary : {};
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────
// Строки данных (entries)
// ─────────────────────────────────────────────────────────────────────────

const ENTRY_COLUMNS =
  'id, data_tag_id AS "dataTagId", record_id AS "recordId", action_id AS "actionId", ' +
  'values, created_by AS "createdBy", created_at AS "createdAt", updated_at AS "updatedAt"';

export async function listEntriesForRecord(recordId: number): Promise<DataTagEntry[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${ENTRY_COLUMNS}
       FROM data_tag_entries
      WHERE record_id=$1 AND account_id=$2
      ORDER BY id`,
    [recordId, acc]
  )).rows as DataTagEntry[];
  return rows;
}

/** Краткая текстовая сводка значений строки для ленты («поле: значение, …»). */
function summarizeValues(fields: DataTagField[], values: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const field of fields) {
    if (!(field.key in values)) continue;
    const raw = values[field.key];
    if (raw === null || raw === undefined || raw === '') continue;
    const num = field.type === 'money' ? numericPart(raw) : null;
    const display = num !== null ? String(num) : typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
    parts.push(`${field.label ?? field.key}: ${display}`);
  }
  // Ограничиваем длину строки ленты (значения полей могут быть большими).
  return parts.join(', ').slice(0, 512);
}

/** Прочитать строку метки в транзакции, ограничивая аккаунтом; иначе 404. */
async function loadTagForWrite(
  c: pg.PoolClient, acc: number, dataTagId: number
): Promise<{ id: number; name: string; fields: DataTagField[] }> {
  const row = (await c.query(
    'SELECT id, name, fields FROM data_tags WHERE id=$1 AND account_id=$2',
    [dataTagId, acc]
  )).rows[0] as { id: number; name: string; fields: DataTagField[] } | undefined;
  if (!row) throw Object.assign(new Error('Метка не найдена'), { status: 404 });
  return { id: row.id, name: row.name, fields: Array.isArray(row.fields) ? row.fields : [] };
}

/**
 * Проверка прав на изменение строк меток данных у записи (defense-in-depth в модели, #504).
 * Системные вызовы (actorId === null) не ограничиваются; пользовательский актор
 * обязан быть сотрудником, не наблюдателем и иметь право правки записи/задачи/обращения.
 */
async function assertCanEditRecordDataTags(recordId: number, actorId: number | null, acc: number): Promise<void> {
  if (actorId == null) return;
  const viewer = await viewerOfActor(actorId, acc);
  if (!viewer) return;
  if (viewer.isStaff === false) {
    throw Object.assign(new Error(t('Доступно сотрудникам')), { status: 403 });
  }
  await assertMayChangeTask(recordId, viewer.userId, { requireExisting: true });
  if (await isRecordAuditor(recordId, viewer.userId)) {
    throw Object.assign(new Error(t('Роль «наблюдатель» на этой записи — доступно только чтение')), { status: 403 });
  }
  await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
}

/**
 * Добавить строку данных метки к записи. В транзакции: валидация → действие ленты
 * (record_actions type='data_tag') → строка data_tag_entries → пересчёт сводки →
 * доменное событие data_tag.entry.created.
 */
export async function addEntry(
  recordId: number, dataTagId: number, values: Record<string, unknown>, actorId: number | null
): Promise<DataTagEntry> {
  const acc = await accountId();
  await assertCanEditRecordDataTags(recordId, actorId, acc);
  return tx(async (c) => {
    // запись должна существовать и принадлежать аккаунту
    const rec = (await c.query(
      'SELECT 1 FROM records WHERE id=$1 AND account_id=$2', [recordId, acc]
    )).rowCount;
    if (!rec) throw Object.assign(new Error('Запись не найдена'), { status: 404 });

    const tag = await loadTagForWrite(c, acc, dataTagId);
    validateValues(tag.fields, values);

    const summary = summarizeValues(tag.fields, values);
    const action = (await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1,$2,'data_tag',$3,$4) RETURNING id`,
      [recordId, actorId, `${tag.name}: ${summary}`, JSON.stringify({ dataTagId, values })]
    )).rows[0] as { id: number };

    const entry = (await c.query(
      `INSERT INTO data_tag_entries (account_id, data_tag_id, record_id, action_id, values, created_by)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING ${ENTRY_COLUMNS}`,
      [acc, dataTagId, recordId, action.id, JSON.stringify(values), actorId]
    )).rows[0] as DataTagEntry;

    await recomputeSummary(c, dataTagId, recordId);
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: recordId,
      type: 'data_tag.entry.created',
      payload: { recordId, dataTagId, entryId: entry.id }, actorId,
    });
    return entry;
  });
}

/** Прочитать строку метки в транзакции (с аккаунтом); иначе 404. */
async function loadEntryForWrite(
  c: pg.PoolClient, acc: number, entryId: number
): Promise<{ id: number; dataTagId: number; recordId: number; values: Record<string, unknown> }> {
  const row = (await c.query(
    `SELECT id, data_tag_id AS "dataTagId", record_id AS "recordId", values
       FROM data_tag_entries WHERE id=$1 AND account_id=$2`,
    [entryId, acc]
  )).rows[0] as { id: number; dataTagId: number; recordId: number; values: Record<string, unknown> } | undefined;
  if (!row) throw Object.assign(new Error('Запись метки не найдена'), { status: 404 });
  return row;
}

/**
 * Обновить значения строки метки. В транзакции: валидация → UPDATE → пересчёт
 * сводки → событие data_tag.entry.updated.
 */
export async function updateEntry(
  recordId: number, entryId: number, values: Record<string, unknown>, actorId: number | null
): Promise<DataTagEntry> {
  const acc = await accountId();
  await assertCanEditRecordDataTags(recordId, actorId, acc);
  return tx(async (c) => {
    const prev = await loadEntryForWrite(c, acc, entryId);
    // Строка метки должна принадлежать записи из URL (иначе — обращение к чужой записи).
    if (prev.recordId !== recordId) throw Object.assign(new Error('Запись метки не найдена'), { status: 404 });
    const tag = await loadTagForWrite(c, acc, prev.dataTagId);
    validateValues(tag.fields, values);

    const entry = (await c.query(
      `UPDATE data_tag_entries SET values=$1, updated_at=now()
        WHERE id=$2 AND account_id=$3
        RETURNING ${ENTRY_COLUMNS}`,
      [JSON.stringify(values), entryId, acc]
    )).rows[0] as DataTagEntry;

    await recomputeSummary(c, prev.dataTagId, prev.recordId);
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: prev.recordId,
      type: 'data_tag.entry.updated',
      payload: { recordId: prev.recordId, dataTagId: prev.dataTagId, entryId }, actorId,
    });
    return entry;
  });
}

/**
 * Удалить строку метки. В транзакции: DELETE → пересчёт сводки →
 * событие data_tag.entry.deleted.
 */
export async function deleteEntry(recordId: number, entryId: number, actorId: number | null): Promise<void> {
  const acc = await accountId();
  await assertCanEditRecordDataTags(recordId, actorId, acc);
  await tx(async (c) => {
    const prev = await loadEntryForWrite(c, acc, entryId);
    if (prev.recordId !== recordId) throw Object.assign(new Error('Запись метки не найдена'), { status: 404 });
    await c.query('DELETE FROM data_tag_entries WHERE id=$1 AND account_id=$2', [entryId, acc]);
    await recomputeSummary(c, prev.dataTagId, prev.recordId);
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: prev.recordId,
      type: 'data_tag.entry.deleted',
      payload: { recordId: prev.recordId, dataTagId: prev.dataTagId, entryId }, actorId,
    });
  });
}
