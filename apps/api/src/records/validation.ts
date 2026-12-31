import { assertAssignableUsers } from '../assignee-validation.js';
import { pool } from '../db.js';
import {
  accountId,
  getObjectTypeByKey,
  initialStatus,
  statusByKey,
  type FieldRow,
  type ObjectType,
} from '../metamodel.js';
import { assertValidRecordDates, hasDateOnly, withZonedDates } from '../record-dates.js';
import { can, assertCanEditFields, hiddenFieldKeys } from '../permissions.js';
import type { RecordCreate } from '@avateam/shared';
import { COMPOSITE_FIELD_BY_KEY, isTaskSeverity, t } from '@avateam/shared';
import { stripCalcKeys } from '../calc.js';
import {
  normalizeDateFields,
  normalizeNumberFields,
  validateDateRange,
  validateFieldData,
  validateRequiredFields,
  validateRequisiteData,
} from '../field-validate.js';
import { datesTimeZone } from '../user-timezone.js';
import { assertDealRules } from '../crm/deal-rules.js';
import { assertMeetingCrmDates } from '../crm/meetings.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { canView, withRecordActor, type Viewer } from './scope.js';
import { assertMayChangeTask, isDevTask, roleOfActor, withDefaultDevAssignee } from './rights.js';

/**
 * Валидация значений COMPOSITE-полей в records.data относительно метамодели.
 * Для каждого поля типа composite значение должно быть объектом подполей и
 * проходить zod-схему из shared (пустые подполя допустимы). Простые типы и
 * поля, отсутствующие в data, не трогаем — хранение в JSONB остаётся как есть.
 *
 * Бросает Error со status:400 при первом нарушении (понятное сообщение для UI).
 */
export function validateCompositeData(
  fields: ReadonlyArray<Pick<FieldRow, 'key' | 'name' | 'type'>>,
  data: Record<string, unknown> | undefined
): void {
  if (!data) return;
  for (const f of fields) {
    const def = COMPOSITE_FIELD_BY_KEY[f.type];
    if (!def) continue; // не составной тип
    if (!(f.key in data)) continue; // поле не передано в патче
    const value = data[f.key];
    if (value == null) continue; // очистка значения — допустимо
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw Object.assign(new Error(t('Поле «{v0}» должно быть объектом подполей', { v0: f.name })), { status: 400 });
    }
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const detail = issue ? `${issue.path.join('.')}: ${issue.message}` : 'некорректное значение';
      throw Object.assign(new Error(t('Поле «{v0}»: {v1}', { v0: f.name, v1: detail })), { status: 400 });
    }
  }
}

/**
 * Обязательные правила задачи: постановщик, исполнитель и срок.
 *
 * Проверяем на сервере, а не в форме: иначе правило обходится через API и через
 * импорт, и в системе снова появляются задачи без ответственного и без срока —
 * ровно то, из-за чего по списку было непонятно, кто что ведёт.
 */
export function assertTaskRules(opts: {
  typeKey: string;
  assigneeIds: readonly number[] | undefined;
  dueAt: string | null | undefined;
  actorId: number | null;
  /** Задача заведена на доске «Разработки» — см. isDevTask. */
  dev?: boolean;
}): void {
  if (opts.typeKey !== 'task') return;
  // Постановщик обязателен всегда: задача без автора не имеет владельца.
  if (!opts.actorId) {
    throw Object.assign(new Error('У задачи должен быть постановщик'), { status: 400 });
  }
  // Исключение для «Разработки», по решению владельца продукта.
  //
  // Там задачу заводят в бэклог доски и разбирают позже: исполнителя и срок
  // назначают на планировании, а не в момент записи мысли. Требование заранее
  // мешало заводить задачи вовсе. В остальных разделах правило прежнее: по
  // списку должно быть видно, кто что ведёт и к какому сроку.
  if (opts.dev) return;
  if (!opts.assigneeIds || opts.assigneeIds.length === 0) {
    throw Object.assign(new Error('У задачи должен быть исполнитель'), { status: 400 });
  }
  if (!opts.dueAt) {
    throw Object.assign(new Error('У задачи должен быть срок'), { status: 400 });
  }
}

/**
 * Существуют ли записи, на которые ссылаются при создании или правке.
 *
 * Проверка ради понятного отказа: без неё нарушение внешнего ключа приходит
 * человеку пятисоткой с именем ограничения, а разбираться в ней некому.
 */
export async function assertReferencesExist(acc: number, refs: {
  projectId?: number | null;
  counterpartyId?: number | null;
  parentId?: number | null;
  teamId?: number | null;
  assigneeIds?: readonly number[];
}, viewer?: Viewer): Promise<void> {
  // Текст отказа пишем целиком: «Команда не найден» — то, что получается, если
  // склеивать род существительного с общим окончанием.
  const one = async (id: number | null | undefined, sql: string, message: string): Promise<void> => {
    if (id == null) return;
    const found = (await pool.query(sql, [id, acc])).rowCount;
    if (!found) throw Object.assign(new Error(`${message}: ${id}`), { status: 400 });
  };

  await one(refs.projectId, `SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id
    WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND ot.key='project'`, 'Проект не найден');
  await one(refs.counterpartyId, `SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id WHERE r.id=$1 AND r.account_id=$2 AND ot.key IN ('contact','counterparty') AND r.deleted_at IS NULL`, 'Контрагент не найден');
  await one(refs.parentId, 'SELECT 1 FROM records WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL', 'Родительская запись не найдена');
  if (viewer) {
    for (const [id, message] of [[refs.projectId, 'Проект не найден'], [refs.parentId, 'Родительская запись не найдена'], [refs.counterpartyId, 'Контрагент не найден']] as const) {
      if (id != null && !(await canView({ id }, viewer))) throw Object.assign(new Error(message), { status: 400 });
    }
  }
  await one(refs.teamId, 'SELECT 1 FROM teams WHERE id=$1 AND account_id=$2', 'Команда не найдена');

  await assertAssignableUsers(acc, refs.assigneeIds ?? []);
}

/*
 * Запрет дублей у поля метамодели (options.noDup).
 *
 * Галочка «запрет дублей» стояла в конструкторе полей и ни на что не влияла: у
 * «№ договора» она включена, а два договора с номером AUDIT-1 создавались
 * подряд. Проверять умеет только сервер — форма видит лишь свою страницу.
 *
 * Сравнение идёт по тексту значения в пределах типа объекта и аккаунта; при
 * правке своя же запись из сравнения исключается.
 */
export async function assertNoDuplicateFields(
  acc: number,
  ot: { id: number; fields: ReadonlyArray<FieldRow> },
  data: Record<string, unknown> | undefined,
  selfId: number | null
): Promise<void> {
  if (!data) return;
  const guarded = ot.fields.filter((f) => {
    const opts = f.options as Record<string, unknown> | null;
    // Ключ уходит в SQL как имя JSON-поля, поэтому пропускаем только
    // identifier-safe ключи — тот же приём, что в компиляторе фильтров.
    return !!opts && opts.noDup === true && f.key in data && /^[a-zA-Z0-9_]+$/.test(f.key);
  });
  for (const f of guarded) {
    const value = data[f.key];
    if (value === null || value === undefined || value === '') continue;
    const text = String(value);
    const params: unknown[] = [acc, ot.id, text];
    let selfSql = '';
    if (selfId != null) {
      params.push(selfId);
      selfSql = ` AND id <> $${params.length}`;
    }
    const dup = (await pool.query(
      `SELECT id FROM records
        WHERE account_id = $1 AND object_type_id = $2 AND data->>'${f.key}' = $3${selfSql}
        LIMIT 1`,
      params
    )).rows[0] as { id: number } | undefined;
    if (dup) {
      throw Object.assign(
        new Error(t('Поле «{v0}»: значение «{v1}» уже занято записью #{v2}', { v0: f.name || f.key, v1: text, v2: dup.id })),
        { status: 400 }
      );
    }
  }
}

/**
 * Проверка данных новой записи — то же, что делает createRecord до INSERT.
 *
 * Вынесено для проверки импорта (GitLab #97): «Проверить» засчитывал годной
 * строку с суммой «abc», а «Импортировать» на ней падал — проверка шла только
 * по названию. Теперь и предпросмотр, и создание зовут одну функцию.
 * Возвращает данные без calc-полей и с числами вместо числовых строк.
 */
export async function validateRecordData(
  acc: number, ot: ObjectType, data: Record<string, unknown> | undefined,
): Promise<Record<string, unknown>> {
  // Даты «ДД.ММ.ГГГГ» — к виду YYYY-MM-DD до проверок (GitLab #100).
  const userData = normalizeDateFields(ot.fields, stripCalcKeys(ot, data));
  validateCompositeData(ot.fields, userData);
  validateFieldData(ot.fields, userData);
  validateDateRange(ot.fields, null, userData);
  validateRequisiteData(userData);
  validateRequiredFields(ot.fields, userData, 'create');
  const normalized = normalizeNumberFields(ot.fields, userData);
  await assertNoDuplicateFields(acc, ot, normalized, null);
  return normalized;
}

/**
 * Всё, что createRecord проверяет до записи в базу: тип, данные полей, правила
 * задачи, права на поля, статус. Без побочных эффектов — поэтому годится и для
 * «Проверить» в импорте CSV (GitLab #97), чтобы предпросмотр отказывал ровно
 * там, где откажет создание.
 */
export async function prepareRecordCreate(
  acc: number, input: RecordCreate, actorId: number | null, origin?: 'gitlab' | 'roadmap',
): Promise<{ ot: ObjectType; userData: Record<string, unknown>; status: ReturnType<typeof initialStatus> }> {
  const ot = await getObjectTypeByKey(input.objectTypeKey);
  if (!ot) throw Object.assign(new Error('Неизвестный тип объекта'), { status: 400 });
  // Цель требует владельца и квартала в той же транзакции. Это также
  // закрывает копирование и проверку строк импорта через общий API.
  if (ot.key === 'goal' && origin !== 'roadmap') {
    throw Object.assign(new Error('Создайте цель в разделе «Роадмап»'), { status: 400 });
  }
  if (input.projectVisibility !== undefined && ot.key !== 'project') {
    throw Object.assign(new Error('Видимость можно настроить только у проекта'), { status: 400 });
  }
  // Calc-поля вычисляемые — убираем их из пользовательского ввода (нельзя задавать руками).
  if (actorId != null && !(await can(ot.id, await roleOfActor(actorId), 'create'))) {
    throw Object.assign(new Error('Создание записей этого типа запрещено'), { status: 403 });
  }
  if (ot.key === 'meeting') {
    if (actorId == null) throw Object.assign(new Error('У встречи должен быть организатор'), { status: 400 });
    assertMeetingCrmDates(input.startAt, input.dueAt);
  }
  const userData = await validateRecordData(acc, ot, input.data);
  assertTaskRules({
    typeKey: ot.key,
    assigneeIds: input.assigneeIds,
    dueAt: input.dueAt,
    actorId,
    dev: isDevTask(input.data),
  });
  // Field-level: запрет записи полей без can_edit для роли актора (owner/admin не ограничены).
  if (input.data) {
    // Только внутренний вызов синхронизации: код из метки GitLab проверен выше
    // по списку значений. Служебные ключи в JSON сами по себе прав не дают.
    const systemSeverity = origin === 'gitlab' && ot.key === 'task' && isTaskSeverity(userData.severity)
      && ot.fields.some(f => f.key === 'severity' && f.type === 'list'
        && f.options?.hidden === true && f.options?._hiddenBy === '0186_task_priority_duplicates');
    const editableKeys = Object.keys(userData).filter(key => key !== 'severity' || !systemSeverity);
    await assertCanEditFields(ot.id, await roleOfActor(actorId), editableKeys);
  }
  /*
   * Неизвестный статус — отказ, а не запись без статуса.
   *
   * Раньше «statusKey»: «nope» принималось молча: запись создавалась со
   * statusId = null, не попадала ни в один фильтр по статусу и выглядела
   * пропавшей. Смена статуса на тот же ключ при этом отвечала 400 — то есть
   * система противоречила сама себе.
   */
  const status = input.statusKey ? statusByKey(ot, input.statusKey) : initialStatus(ot);
  if (input.statusKey && !status) {
    throw Object.assign(new Error(t('Неизвестный статус: {v0}', { v0: input.statusKey })), { status: 400 });
  }
  if (actorId != null) assertDealRules({ typeKey: ot.key, data: userData, status, mode: 'create' });
  return { ot, userData, status };
}

/**
 * Ввод создания в том виде, в каком его проверяют и пишут: дата без времени —
 * день в поясе того, кто правит, а не полночь UTC (жучки №137, №184, №210: при
 * организации на UTC «сегодня» становилось «завтра 08:59»); у задачи
 * «Разработки» без исполнителя — исполнитель по умолчанию. Общая для
 * createRecord и checkRecordCreate, чтобы «Проверить» в импорте видел то же.
 */
export async function createInputOf(
  rawInput: RecordCreate, actorId: number | null, { authorIsAssignee = true }: { authorIsAssignee?: boolean } = {},
): Promise<RecordCreate> {
  // Подзадача меняет родителя (#129). Проверяем и при прямом вызове модели,
  // и при проверке импорта до разбора дат и правил дочерней задачи (#183).
  if (rawInput.parentId != null) {
    if (!Number.isSafeInteger(rawInput.parentId) || rawInput.parentId <= 0) {
      throw Object.assign(new Error('Неверный номер родительской записи'), { status: 400 });
    }
    await assertMayChangeTask(rawInput.parentId, actorId, { requireExisting: true });
    if (actorId != null) {
      await assertMayHandleTicket(rawInput.parentId, { userId: actorId, role: await roleOfActor(actorId) });
    }
  }
  assertValidRecordDates(rawInput);
  const zoned = hasDateOnly(rawInput) ? withZonedDates(rawInput, await datesTimeZone(actorId)) : rawInput;
  return authorIsAssignee ? withDefaultDevAssignee(zoned, actorId) : zoned;
}

/** Проверить, создастся ли запись, ничего не создавая (dry-run импорта). */
export async function checkRecordCreate(rawInput: RecordCreate, actorId: number | null): Promise<void> {
  return withRecordActor(actorId, async () => {
    const acc = await accountId();
    await prepareRecordCreate(acc, await createInputOf(rawInput, actorId), actorId);
  });
}

/**
 * Перемещение не раскрывает скрытые поля.
 *
 * data при смене типа сохраняется целиком. Участник, которому «Интерес» сделки
 * закрыт, переносил сделку в тип, где поле не закрыто, — и читал значение в
 * карточке. Такой перенос делает тот, кому поле видно (проверка путей утечки
 * к жучкам №235–237).
 */
export async function assertMoveKeepsFieldsHidden(
  fromTypeId: number, toTypeId: number, data: Record<string, unknown> | null, actorId: number | null
): Promise<void> {
  const role = await roleOfActor(actorId);
  if (role !== 'member') return;
  const [fromHidden, toHidden] = await Promise.all([hiddenFieldKeys(fromTypeId, role), hiddenFieldKeys(toTypeId, role)]);
  if (Object.keys(data ?? {}).some((k) => fromHidden.has(k) && !toHidden.has(k))) {
    throw Object.assign(
      new Error('В записи есть поля, скрытые от вас, — переместить её в этот тип может администратор'),
      { status: 403 }
    );
  }
}
