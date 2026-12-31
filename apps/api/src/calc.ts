// Вычисляемые поля (calc): оркестрация расчёта формул над данными записи.
//
// Тип поля `calc` (field-types) хранит в options.formula строку-формулу и в
// options.output — желаемый тип результата. Значение материализуется в
// records.data (JSONB), чтобы оставаться фильтруемым/сортируемым (GIN).
//
// Безопасный движок формул живёт в @avateam/shared (без eval/new Function). Здесь —
// только склейка: собрать определения calc-полей типа, построить scope (поля записи
// + агрегаты меток данных как `dataTag.<key>.<summary>`) и вызвать computeCalcValues.
//
// Зависимости направлены наружу: calc.ts → { metamodel, shared/formula, data-tags/model }.
// Модель Data Tags про calc НЕ знает (нет обратного импорта) — цикла нет.

import { tx, type Db } from './db.js';
import { accountTimezone, getObjectTypeByKey, type ObjectType } from './metamodel.js';
import {
  computeCalcValues,
  extractIdentifiers,
  isRetiredField,
  type FormulaEvalOptions,
  type FormulaValue,
} from '@avateam/shared';
import { getSummariesForRecord } from './data-tags/model.js';

interface CalcDef {
  key: string;
  formula: string;
  output?: string;
}

/** Определения calc-полей типа (только с непустой формулой). */
function calcDefsOf(ot: ObjectType): CalcDef[] {
  const defs: CalcDef[] = [];
  for (const f of ot.fields) {
    if (f.type !== 'calc') continue;
    const opts = (f.options ?? {}) as Record<string, unknown>;
    const formula = typeof opts.formula === 'string' ? opts.formula.trim() : '';
    if (!formula) continue;
    const output = typeof opts.output === 'string' ? opts.output : undefined;
    defs.push({ key: f.key, formula, output });
  }
  return defs;
}

/** Ссылается ли хоть одна формула на агрегаты меток (dataTag.*) — по AST-идентификаторам. */
function referencesDataTag(defs: CalcDef[]): boolean {
  return defs.some((d) => {
    try {
      return extractIdentifiers(d.formula).some((id) => id === 'dataTag' || id.startsWith('dataTag.'));
    } catch {
      // Формула уже валидируется при сохранении поля; здесь — безопасный строковый фолбэк.
      return d.formula.includes('dataTag');
    }
  });
}

/** Множество ключей calc-полей типа. */
export function calcFieldKeys(ot: ObjectType): Set<string> {
  return new Set(ot.fields.filter((f) => f.type === 'calc').map((f) => f.key));
}

/**
 * Убрать из пользовательского ввода значения calc-полей — они вычисляемые и не
 * должны задаваться руками, — и полей, выведенных из употребления
 * (options.retired: их заменил расчёт, как «Прогресс, %» проекта — решение
 * владельца 21.10.2026). Хранимое значение такого поля остаётся как было:
 * патч data сливается с ним, а не заменяет. Возвращает НОВЫЙ объект
 * (исходный не мутируется).
 */
export function stripCalcKeys(
  ot: ObjectType,
  data: Record<string, unknown> | undefined
): Record<string, unknown> {
  if (!data) return {};
  const calc = new Set([...calcFieldKeys(ot), ...ot.fields.filter(isRetiredField).map((f) => f.key)]);
  if (!calc.size) return { ...data };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) if (!calc.has(k)) out[k] = v;
  return out;
}

/** scope формул: плоские поля записи + агрегаты меток под ключом `dataTag`. */
function buildScope(
  data: Record<string, unknown>,
  aggregates: Record<string, Record<string, number>>
): Record<string, unknown> {
  return { ...data, dataTag: aggregates };
}

export interface ComputeCalcOptions extends FormulaEvalOptions {
  /** Выполнить чтение агрегатов меток на текущем соединении транзакции (защита от pool self-deadlock). */
  db?: Db;
  /** Предзагруженные агрегаты меток записи (чтобы не делать повторный запрос). */
  dataTagSummaries?: Record<string, Record<string, number>>;
}

/**
 * Вычислить calc-поля для записи на этапе записи (create/update). Если формулы
 * ссылаются на dataTag.* и есть recordId — подгружает агрегаты меток (иначе лишний
 * запрос не делается). recordId=null для новой записи (агрегатов ещё нет).
 * Возвращает карту { calcKey: value }, готовую к мёржу в records.data.
 */
export async function computeCalcForRecord(
  ot: ObjectType,
  data: Record<string, unknown>,
  recordId: number | null,
  options?: ComputeCalcOptions
): Promise<Record<string, FormulaValue>> {
  const defs = calcDefsOf(ot);
  if (!defs.length) return {};
  let aggregates: Record<string, Record<string, number>> = {};
  if (options?.dataTagSummaries !== undefined) {
    aggregates = options.dataTagSummaries;
  } else if (recordId != null && referencesDataTag(defs)) {
    aggregates = await getSummariesForRecord(recordId, options?.db);
  }
  const timeZone = options?.timeZone ?? await accountTimezone();
  return computeCalcValues(defs, buildScope(data, aggregates), { now: options?.now, timeZone });
}

/**
 * Пересчитать calc-поля записи и сохранить, ЕСЛИ изменились (без эмита события —
 * это производное обновление). Используется воркером при изменении строк меток
 * (агрегат-зависимые формулы) и доступен для точечного пересчёта.
 */
export async function recomputeRecordCalc(
  recordId: number,
  options?: FormulaEvalOptions
): Promise<void> {
  // Часовой пояс читаем ДО tx(), чтобы внутри транзакции не брать второе соединение из пула.
  const timeZone = options?.timeZone ?? await accountTimezone();
  // Транзакция + FOR UPDATE на строке записи: между чтением data, вычислением и
  // записью никакой другой апдейт records.data (HTTP-патч/параллельный воркер) не
  // вклинится — иначе устаревший снимок перезаписал бы свежие данные.
  await tx(async (c) => {
    const row = (await c.query(
      `SELECT r.data, ot.key AS "objectTypeKey"
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id=$1 FOR UPDATE OF r`,
      [recordId]
    )).rows[0] as { data: Record<string, unknown> | null; objectTypeKey: string } | undefined;
    if (!row) return;
    const ot = await getObjectTypeByKey(row.objectTypeKey);
    if (!ot) return;
    const defs = calcDefsOf(ot);
    if (!defs.length) return;

    const data = row.data ?? {};
    const aggregates = referencesDataTag(defs) ? await getSummariesForRecord(recordId, c) : {};
    const calc = computeCalcValues(defs, buildScope(data, aggregates), { ...options, timeZone });

    // Применяем только при реальном изменении (calc-значения — примитивы FormulaValue,
    // поэтому строгое сравнение корректно). Избегаем лишних UPDATE/updated_at.
    let changed = false;
    for (const [k, v] of Object.entries(calc)) {
      if ((data as Record<string, unknown>)[k] !== v) { changed = true; break; }
    }
    if (!changed) return;

    const merged = { ...data, ...calc };
    await c.query('UPDATE records SET data=$1, updated_at=now() WHERE id=$2', [JSON.stringify(merged), recordId]);
  });
}
