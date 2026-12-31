import { isDeepStrictEqual } from 'node:util';
import { pool, tx } from '../db.js';
import { finishRecordCreation, type CreationRecord } from './creation-hook.js';
import { finishTaskTemplate, type TemplateRecord } from '../task-template-rules.js';
import { emit } from '../events.js';
import { accountId, accountTimezone, getObjectTypeByKey, initialStatus, statusByKey } from '../metamodel.js';
import { endOfZonedDay, hasDateOnly, withZonedDates } from '../record-dates.js';
import { teamForNewRecord } from '../teams.js';
import { can, assertCanEditFields } from '../permissions.js';
import { notifyMany } from '../notifications.js';
import { afterTicketCounterparty, syncContactTickets } from '../helpdesk/client.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { applyTicketDeadline } from '../helpdesk/sla.js';
import { t, type RecordCreate, type RecordUpdate } from '@avateam/shared';
import { stripCalcKeys, computeCalcForRecord } from '../calc.js';
import {
  normalizeDateFields,
  normalizeNumberFields,
  validateDateRange,
  validateFieldData,
  validateRequiredFields,
  validateRequisiteData,
} from '../field-validate.js';
import {
  createProjectVisibility,
  saveProjectVisibility,
  assertRecordPrivacyChange,
  projectForRecordClone,
} from '../dev/project-access.js';
import {
  computeSeveritySlaDeadline,
  normalizeSlaSeverity,
  resolveOrgSlaTimeZone,
} from '../dev/severity-sla.js';
import { cloneableData, cloneScheduleAndPeople, type CloneSource } from '../record-clone.js';
import { copyRecordPageInTx, hasRecordPage } from '../record-page/model.js';
import { datesTimeZone } from '../user-timezone.js';
import { assertDealRules } from '../crm/deal-rules.js';
import { assertMeetingCrmDates, assertMeetingCrmEditor, syncCalendarFromMeetingRecord } from '../crm/meetings.js';
import {
  logProjectMutationChanges,
  recordProjectHistoryEvent,
} from '../dev/project-history-log.js';
import { extractReleaseValue, syncTaskToReleaseBoard } from '../dev/release-close.js';
import { canView, withRecordActor, type Viewer } from './scope.js';
import {
  assertCanChangeAuthor,
  assertCanEditTask,
  assertMayChangeTask,
  isDevTask,
  roleOfActor,
  viewerOfActor,
} from './rights.js';
import { getRecord, recordForActor } from './read.js';
import { assertTaskDeadlines } from './subtask-deadlines.js';
import {
  assertMoveKeepsFieldsHidden,
  assertNoDuplicateFields,
  assertReferencesExist,
  createInputOf,
  prepareRecordCreate,
  validateCompositeData,
} from './validation.js';

/** Создание записи: вставка + событие record.created в одной транзакции. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function createRecord(rawInput: RecordCreate, actorId: number | null): Promise<any> {
  return withRecordActor(actorId, () => createRecordInPermissionContext(rawInput, actorId));
}

/** Импорт и вебхук передают вычисленные из меток данные отдельно от режима вызова. */
export async function createGitLabTask(
  input: RecordCreate & { objectTypeKey: 'task' }, actorId: number, silent: boolean, authorIsAssignee = true,
): Promise<{ id: number }> {
  return withRecordActor(actorId, () => createRecordInPermissionContext(input, actorId, { silent, authorIsAssignee }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function createRecordInPermissionContext(rawInput: RecordCreate, actorId: number | null, gitLab?: { silent: boolean; authorIsAssignee: boolean }): Promise<any> {
  const acc = await accountId();
  const input = await createInputOf(rawInput, actorId, { authorIsAssignee: gitLab?.authorIsAssignee });
  const actorViewer = await viewerOfActor(actorId, acc);
  const slaSeverity = input.objectTypeKey === 'task' ? normalizeSlaSeverity(input.data?.severity) : null;
  let computedSlaDeadlineIso: string | null = null;
  let effectiveInput = input;
  if (slaSeverity) {
    const slaTz = resolveOrgSlaTimeZone(await accountTimezone());
    const computed = computeSeveritySlaDeadline(slaSeverity, new Date(), slaTz);
    if (computed) {
      computedSlaDeadlineIso = computed.toISOString();
      if (!input.dueAt) {
        effectiveInput = { ...input, dueAt: computedSlaDeadlineIso };
      }
    }
  }
  const { ot, userData, status } = await prepareRecordCreate(acc, effectiveInput, actorId, gitLab ? 'gitlab' : undefined);
  // Вычисляем calc-поля (на новой записи агрегатов меток ещё нет → recordId=null).
  const calc = await computeCalcForRecord(ot, userData, null);
  const slaMeta = slaSeverity && computedSlaDeadlineIso
    ? {
        ...(userData.slaDeadlineAt ? {} : { slaDeadlineAt: computedSlaDeadlineIso }),
        slaSeverity,
      }
    : {};
  const dataToStore = { ...userData, ...slaMeta, ...calc };
  /*
   * Подзадача наследует проект и команду родителя, если они не заданы явно, —
   * иначе созданная из карточки подзадача «лежит непонятно где» (баг №5).
   *
   * Если родитель сам проект, проектом становится он: подзадача из карточки
   * проекта получала только parentId, в задачах проекта не появлялась и
   * числилась «дочерней записью» без принадлежности.
   */
  let parentProjectId: number | null = null;
  let parentTeamId: number | null = null;
  if (input.parentId != null) {
    const parent = (await pool.query(
      `SELECT r.project_id AS "projectId", r.team_id AS "teamId", ot.key AS "typeKey"
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id = $1 AND r.account_id = $2`,
      [input.parentId, acc]
    )).rows[0] as { projectId: number | null; teamId: number | null; typeKey: string } | undefined;
    parentProjectId = parent?.typeKey === 'project' ? input.parentId : (parent?.projectId ?? null);
    parentTeamId = parent?.teamId ?? null;
  }
  const projectId = input.projectId ?? parentProjectId;
  const teamId = input.teamId ?? parentTeamId ?? (await teamForNewRecord(actorId));

  /*
   * Ссылки проверяем до записи.
   *
   * Несуществующий проект, контрагент, команда или исполнитель доезжали до
   * базы, и человек получал 500 с текстом ограничения внешнего ключа. Отказ
   * должен называть, чего именно не нашли, — и до попытки записи, а не после.
   */
  if (input.counterpartyId != null && input.objectTypeKey === 'contact') {
    const target = (await pool.query(`SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND ot.key='counterparty'`, [input.counterpartyId, acc])).rowCount;
    if (!target) throw Object.assign(new Error('Для контакта выберите организацию или ИП из справочника контрагентов'), { status: 400 });
  }
  await assertReferencesExist(acc, {
    projectId,
    counterpartyId: input.counterpartyId ?? null,
    parentId: input.parentId ?? null,
    teamId,
    assigneeIds: input.assigneeIds ?? [],
    // Проект задаче из GitLab выбирает привязка репозитория, а не автор события. У бота
    // интеграции прав на проект нет, и проверка «виден ли автору» теряла такие задачи (#403).
  }, gitLab ? undefined : actorViewer);
  const id = await tx(async (c) => {
    if (ot.key === 'task' && actorId != null && !gitLab && effectiveInput.parentId != null) {
      await assertTaskDeadlines(c, acc, effectiveInput);
    }
    const rec = await c.query(
      `INSERT INTO records (account_id, object_type_id, title, status_id, project_id, counterparty_id, parent_id, author_id, team_id, data, start_at, due_at, sla_deadline_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
               CASE WHEN $13::int IS NULL THEN NULL ELSE now() + make_interval(mins => $13::int) END) RETURNING id`,
      [acc, ot.id, effectiveInput.title ?? '', status?.id ?? null,
       projectId ?? null, effectiveInput.counterpartyId ?? null, effectiveInput.parentId ?? null,
       actorId, teamId, JSON.stringify(dataToStore), effectiveInput.startAt ?? null, effectiveInput.dueAt ?? null,
       status?.time_limit_minutes ?? null]
    );
    const recId = rec.rows[0].id as number;
    if (ot.key === 'project') await createProjectVisibility(c, recId, acc, actorId, input.projectVisibility);
    /*
     * Подзадача НЕ встаёт на доску отдельной карточкой.
     *
     * Прежде она вставала рядом с родителем — и та же работа считалась дважды:
     * карточка родителя показывает подзадачи счётчиком «2/4» и списком, а рядом
     * лежали те же подзадачи самостоятельными карточками. Сводка спринта
     * считала их отдельными задачами, а закрытие чек-листом оставляло карточку
     * в «Бэклоге» зачёркнутой.
     *
     * Нужна подзадача отдельной карточкой — её добавляют на доску руками; это
     * осознанное решение, а не побочный эффект создания.
     */
    for (const uid of input.assigneeIds ?? []) {
      await c.query(
        `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee') ON CONFLICT DO NOTHING`,
        [recId, uid]
      );
    }
    /*
     * Исполнителю сообщают, что на него поставили задачу.
     *
     * Назначение ПОСЛЕ создания уведомляло (addAssignee), а назначение ПРИ
     * создании — нет: человеку ставили задачу, и он узнавал об этом, только
     * случайно открыв список. Жучок №44.
     */
    const toNotify = [...new Set(input.assigneeIds ?? [])].filter((uid) => uid !== actorId);
    if (toNotify.length && !gitLab?.silent) {
      const title = effectiveInput.title?.trim() || t('без названия');
      const notice = ot.key === 'task'
        ? t('Вам поставили задачу: «{title}»', { title })
        : ot.name?.trim()
          ? t('Вас назначили ответственным ({type}): «{title}»', { type: ot.name.trim(), title })
          : t('Вас назначили ответственным: «{title}»', { title });
      await notifyMany(acc, toNotify, 'assigned', notice, recId, c);
    }

    // Обращение: срок SLA — по уровню клиента и рабочему времени (helpdesk/sla.ts).
    await applyTicketDeadline(c, acc, recId);
    /*
     * Подзадача — событие и в жизни родителя.
     *
     * Создание подзадачи не оставляло следа у родителя: «История» молчала, и
     * было не понять, кто и когда разбил задачу на части (жучки №124, №180).
     */
    if (input.parentId != null) {
      await c.query(
        `INSERT INTO record_actions (record_id, author_id, type, text, payload)
         VALUES ($1,$2,'system',$3,$4::jsonb)`,
        [input.parentId, actorId, `добавил подзадачу #${recId} «${input.title || 'без названия'}»`,
         JSON.stringify({ kind: 'child', action: 'added', childId: recId })]
      );
    }
    await emit(c, { accountId: acc, aggregateType: 'record', aggregateId: recId, type: 'record.created',
      payload: { objectTypeKey: ot.key }, actorId }, gitLab?.silent ? 'audit-only' : 'deliver');
    if (ot.key === 'meeting') await syncCalendarFromMeetingRecord(recId, c);
    if (ot.key === 'task') {
      if (projectId != null) {
        await recordProjectHistoryEvent(c, {
          accountId: acc,
          projectId,
          actorId,
          kind: 'scope_change',
          payload: { action: 'added', recordId: recId, title: effectiveInput.title ?? '' },
        });
      }
      const releaseVal = extractReleaseValue(dataToStore);
      if (releaseVal !== null) {
        await syncTaskToReleaseBoard(recId, releaseVal, actorId, { client: c, accountId: acc, projectId: projectId ?? null });
      }
      const template: TemplateRecord = rawInput;
      await template[finishTaskTemplate]?.(c, recId, projectId ?? null, teamId ?? null);
    }
    await (rawInput as CreationRecord)[finishRecordCreation]?.(c, recId);
    return recId;
  });
  // В закрытом от бота проекте recordForActor вернёт пусто уже после записи: повтор события завёл бы дубль.
  return gitLab ? { id } : recordForActor(id, actorId);
}

// ─── Move-It = Change-It ─────────────────────────────────────────────────────
// Перемещение записи в другой тип объекта = смена её классификации БЕЗ потери
// идентичности (id, лента, комментарии, время — всё на том же record_id остаётся).
// Статус переносится по совпадению ключа (напр. 'new'→'new'), иначе → начальный
// статус целевого типа; data сохраняется, calc-поля пересчитываются под новый тип.

/** Сменить тип объекта записи (перемещение). RBAC проверяется в роуте. */
export async function moveRecord(
  id: number, targetTypeKey: string, actorId: number | null, opts: { statusKey?: string } = {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  return withRecordActor(actorId, () => moveRecordInPermissionContext(id, targetTypeKey, actorId, opts));
}

async function moveRecordInPermissionContext(
  id: number, targetTypeKey: string, actorId: number | null, opts: { statusKey?: string } = {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  await assertMayChangeTask(id, actorId);
  const acc = await accountId();
  const targetOt = await getObjectTypeByKey(targetTypeKey);
  if (!targetOt) throw Object.assign(new Error('Неизвестный целевой тип'), { status: 400 });
  if (actorId != null && !(await can(targetOt.id, await roleOfActor(actorId), 'create'))) {
    throw Object.assign(new Error('Создание записей целевого типа запрещено'), { status: 403 });
  }
  await tx(async (c) => {
    const cur = (await c.query(
      `SELECT r.id, r.object_type_id, r.data, ot.key AS from_key, s.key AS status_key
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL FOR NO KEY UPDATE OF r`,
      [id, acc]
    )).rows[0] as { id: number; object_type_id: number; data: Record<string, unknown> | null; from_key: string; status_key: string | null } | undefined;
    if (!cur) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    if (cur.object_type_id === targetOt.id) throw Object.assign(new Error('Запись уже этого типа'), { status: 400 });
    if (cur.from_key === 'goal' || targetOt.key === 'goal') {
      throw Object.assign(new Error('Нельзя изменить тип квартальной цели или перевести в него запись'), { status: 400 });
    }
    if (cur.from_key === 'meeting' || targetOt.key === 'meeting') {
      throw Object.assign(new Error('Создайте встречу через календарь или карточку встречи: её тип связан с календарём'), { status: 400 });
    }
    await assertMoveKeepsFieldsHidden(cur.object_type_id, targetOt.id, cur.data, actorId);

    /*
     * Смена типа не обходит правила целевого типа.
     *
     * Обращение без исполнителя и срока превращалось в задачу одним нажатием —
     * и получалась задача, которую нельзя ни переименовать, ни закрыть: правка
     * тут же требовала срок. Проверяем то же самое до перемещения и говорим,
     * чего не хватает.
     */
    if (targetOt.key === 'task' && !isDevTask(cur.data)) {
      const due = (await c.query('SELECT due_at FROM records WHERE id = $1', [id])).rows[0] as
        { due_at: Date | null } | undefined;
      const assignees = (await c.query(
        // Наблюдатель — не исполнитель (жучок №113): его одного недостаточно.
        `SELECT count(*)::int AS n FROM record_assignees ra JOIN users au ON au.id=ra.user_id WHERE ra.record_id = $1 AND ra.role <> 'auditor' AND au.status <> 'blocked'`, [id]
      )).rows[0] as { n: number };
      const missing: string[] = [];
      if (assignees.n === 0) missing.push('исполнителя');
      if (!due?.due_at) missing.push('срок');
      if (missing.length) {
        throw Object.assign(
          new Error(t('Чтобы сделать запись задачей, укажите {v0}', { v0: missing.join(' и ') })),
          { status: 400 }
        );
      }
    }

    // Статус: явный opts.statusKey обязан существовать в целевом наборе (#474),
    // иначе совпадение ключа в целевом наборе → иначе начальный.
    const targetStatus = opts.statusKey !== undefined
      ? statusByKey(targetOt, opts.statusKey)
      : (statusByKey(targetOt, cur.status_key ?? '') ?? initialStatus(targetOt));
    if (opts.statusKey !== undefined && !targetStatus) {
      throw Object.assign(new Error(t('Неизвестный статус')), { status: 400 });
    }

    // Данные сохраняем; calc-поля пересчитываем под целевой тип (у него свои calc-определения).
    const carried = stripCalcKeys(targetOt, (cur.data ?? {}) as Record<string, unknown>);
    const calc = await computeCalcForRecord(targetOt, carried, id);
    const dataToStore = { ...carried, ...calc };

    await c.query(
      `UPDATE records
          SET object_type_id=$1, status_id=$2, data=$3, status_since=now(), sla_notified_at=NULL,
              sla_deadline_at = CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(mins => $4::int) END,
              updated_at=now()
        WHERE id=$5 AND account_id=$6`,
      [targetOt.id, targetStatus?.id ?? null, JSON.stringify(dataToStore), targetStatus?.time_limit_minutes ?? null, id, acc]
    );
    // Системное действие в ленте — фиксируем перемещение (видно в хронике/ленте).
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, payload)
       VALUES ($1,$2,'system',$3)`,
      [id, actorId, JSON.stringify({ kind: 'move', fromTypeKey: cur.from_key, toTypeKey: targetOt.key, toStatusId: targetStatus?.id ?? null })]
    );
    await emit(c, {
      accountId: acc, aggregateType: 'record', aggregateId: id, type: 'record.updated',
      payload: { recordId: id, moved: { from: cur.from_key, to: targetOt.key } }, actorId,
    });
  });
  return recordForActor(id, actorId);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function updateRecord(id: number, rawPatch: RecordUpdate, actorId: number | null): Promise<any> {
  return withRecordActor(actorId, async () => {
    await updateRecordInPermissionContext(id, rawPatch, actorId);
    return recordForActor(id, actorId);
  });
}

/** Apply the same guarded mutation when the caller does not need a hydrated card. */
export async function updateRecordWithoutResult(
  id: number, rawPatch: RecordUpdate, actorId: number | null, expectedDueAt?: string | null,
  expectedGitLabDeadline?: unknown,
): Promise<void> {
  return withRecordActor(actorId, () => updateRecordInPermissionContext(id, rawPatch, actorId, expectedDueAt, expectedGitLabDeadline));
}

async function updateRecordInPermissionContext(
  id: number, rawPatch: RecordUpdate, actorId: number | null, expectedDueAt?: string | null,
  expectedGitLabDeadline?: unknown,
): Promise<void> {
  await assertMayChangeTask(id, actorId);
  const acc = await accountId();
  // Дата без времени — день в поясе того, кто правит, а не полночь UTC (жучки №137, №210).
  const patch = hasDateOnly(rawPatch) ? withZonedDates(rawPatch, await datesTimeZone(actorId)) : rawPatch;
  const actorViewer = await viewerOfActor(actorId, acc);
  if (actorViewer && !(await canView({ id }, actorViewer))) {
    throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  }

  // Тип и текущее состояние нужны до транзакции: по ним решаем, применимы ли
  // правила задачи и вправе ли актор её менять.
  const head = (await pool.query(
    `SELECT ot.key AS "typeKey", r.due_at AS "dueAt", r.data, r.author_id AS "authorId",
            -- Наблюдатель — не исполнитель (жучок №113): его одного недостаточно.
            (SELECT count(*) FROM record_assignees ra JOIN users au ON au.id=ra.user_id WHERE ra.record_id=r.id AND ra.role <> 'auditor' AND au.status <> 'blocked')::int AS "assigneeCount"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1`,
    [id]
  )).rows[0] as {
    typeKey: string; dueAt: string | null; assigneeCount: number; data: unknown; authorId: number | null;
  } | undefined;
  // Включая смену постановщика и заголовка. Форма цели проверяет владельца и версию.
  if (head?.typeKey === 'goal') {
    throw Object.assign(new Error('Измените цель в разделе «Роадмап»'), { status: 403 });
  }
  if (head?.typeKey === 'meeting' && actorId != null) {
    await assertMeetingCrmEditor(id, actorId);
    if (patch.authorId !== undefined && patch.authorId !== head.authorId) {
      throw Object.assign(new Error('Организатора встречи нельзя изменить через постановщика'), { status: 400 });
    }
  }
  if (patch.projectVisibility !== undefined && head?.typeKey !== 'project') {
    throw Object.assign(new Error('Видимость можно настроить только у проекта'), { status: 400 });
  }

  if (patch.authorId !== undefined) {
    await assertCanChangeAuthor(head?.authorId ?? null, actorId);
    const known = (await pool.query(
      'SELECT 1 FROM users WHERE id=$1 AND account_id=$2', [patch.authorId, acc]
    )).rowCount;
    if (!known) {
      throw Object.assign(new Error(t('Сотрудник не найден: {v0}', { v0: patch.authorId })), { status: 400 });
    }
  }

  const headData = (head?.data && typeof head.data === 'object' ? head.data : {}) as Record<string, unknown>;
  const patchHasSeverity = head?.typeKey === 'task' && patch.data !== undefined && 'severity' in patch.data;
  const nextSlaSeverity = patchHasSeverity ? normalizeSlaSeverity(patch.data?.severity) : null;
  const headSlaSeverity = patchHasSeverity ? normalizeSlaSeverity(headData.severity) : null;
  let autoSlaDeadlineIso: string | null = null;
  let autoSlaDueAt: string | undefined;
  if (patchHasSeverity && nextSlaSeverity && nextSlaSeverity !== headSlaSeverity) {
    const slaTz = resolveOrgSlaTimeZone(await accountTimezone());
    const computed = computeSeveritySlaDeadline(nextSlaSeverity, new Date(), slaTz);
    if (computed) {
      autoSlaDeadlineIso = computed.toISOString();
      if (patch.dueAt === undefined && !head.dueAt) {
        autoSlaDueAt = autoSlaDeadlineIso;
      }
    }
  }

  if (head?.typeKey === 'task') {
    await assertCanEditTask(id, actorId);

    // Правило вводим и для унаследованных задач: правка — подходящий момент,
    // чтобы задача обзавелась ответственным и сроком. Проверяем ИТОГОВОЕ
    // состояние, а не патч: срок мог быть проставлен раньше.
    // Задачам «Разработки» исполнитель и срок не навязываются и при правке:
    // иначе поправить название задачи из бэклога было бы нельзя.
    if (!isDevTask(head.data)) {
      const dueAfter = patch.dueAt !== undefined ? patch.dueAt : (autoSlaDueAt ?? head.dueAt);
      if (!dueAfter) {
        throw Object.assign(new Error('У задачи должен быть срок — укажите его при сохранении'), { status: 400 });
      }
      if (head.assigneeCount === 0) {
        throw Object.assign(new Error('У задачи должен быть исполнитель — назначьте его при сохранении'), { status: 400 });
      }
    }
  }
  if (patch.counterpartyId != null && head?.typeKey === 'contact') {
    const target = (await pool.query(`SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND ot.key='counterparty'`, [patch.counterpartyId, acc])).rowCount;
    if (!target) throw Object.assign(new Error('Для контакта выберите организацию или ИП из справочника контрагентов'), { status: 400 });
  }
  if (patch.counterpartyId === id) throw Object.assign(new Error('Нельзя привязать запись к самой себе'), { status: 400 });
  const checkDeadlines = (actorId != null || expectedDueAt !== undefined) && head?.typeKey === 'task'
    && (patch.dueAt !== undefined || patch.parentId !== undefined || patchHasSeverity);
  await tx(async (c) => {
    // Всегда берём FOR NO KEY UPDATE на строке записи (GitLab #727): в READ COMMITTED
    // параллельные PATCH разных полей JSONB data (и воркер recomputeRecordCalc)
    // иначе читают устаревший снимок и молча затирают изменения друг друга.
    const cur = (await c.query(
      `SELECT r.data, r.title AS "oldTitle", ot.key AS "objectTypeKey",
              r.due_at AS "oldDueAt", r.start_at AS "oldStartAt",
              r.project_id AS "oldProjectId", r.team_id AS "oldTeamId",
              r.author_id AS "oldAuthorId", r.parent_id AS "oldParentId",
              s.key AS "statusKey", s.active AS "statusActive", s.outcome AS "statusOutcome"
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id=r.status_id
        WHERE r.id=$1 FOR NO KEY UPDATE OF r`,
      [id]
    )).rows[0];
    if (!cur) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    if ((expectedDueAt !== undefined && (cur.oldDueAt == null ? null : new Date(cur.oldDueAt).toISOString()) !== expectedDueAt)
      || (expectedGitLabDeadline !== undefined && !isDeepStrictEqual(cur.data?._gitlabIssue?.deadline ?? null, expectedGitLabDeadline))) {
      throw Object.assign(new Error('Срок изменился во время синхронизации'), { status: 409, code: 'record_due_changed' });
    }
    if (cur.objectTypeKey === 'meeting') {
      assertMeetingCrmDates(
        patch.startAt !== undefined ? patch.startAt : cur.oldStartAt == null ? null : new Date(cur.oldStartAt).toISOString(),
        patch.dueAt !== undefined ? patch.dueAt : cur.oldDueAt == null ? null : new Date(cur.oldDueAt).toISOString(),
      );
    }
    await assertRecordPrivacyChange(c, id, actorId, patch);
    const visibilityChange = patch.projectVisibility !== undefined
      ? await saveProjectVisibility(c, id, acc, actorId, patch.projectVisibility) : undefined;
    // Тип объекта нужен и для валидации полей, и для пересчёта calc — берём один раз.
    const ot = patch.data !== undefined ? await getObjectTypeByKey(cur.objectTypeKey) : null;
    // Calc-поля вычисляемые — убираем их из пользовательского патча; валидируем остальное.
    let userPatchData: Record<string, unknown> | undefined;
    if (patch.data !== undefined) {
      userPatchData = ot ? normalizeDateFields(ot.fields, stripCalcKeys(ot, patch.data)) : patch.data;
      if (ot) {
        validateCompositeData(ot.fields, userPatchData);
        validateFieldData(ot.fields, userPatchData);
        validateDateRange(ot.fields, cur.data, userPatchData);
        validateRequisiteData(userPatchData);
        validateRequiredFields(ot.fields, userPatchData, 'update');
        userPatchData = normalizeNumberFields(ot.fields, userPatchData);
        await assertNoDuplicateFields(acc, ot, userPatchData, id);
        // Field-level: запрет записи полей без can_edit для роли актора
        // (owner/admin не ограничены). Бросает 403 до изменения данных.
        await assertCanEditFields(ot.id, await roleOfActor(actorId), Object.keys(userPatchData));
      }
    }
    const sets: string[] = []; const vals: unknown[] = [];
    if (actorId != null && userPatchData !== undefined) {
      assertDealRules({
        typeKey: cur.objectTypeKey, data: { ...(cur.data ?? {}), ...userPatchData },
        status: cur.statusKey ? { key: cur.statusKey, active: cur.statusActive, outcome: cur.statusOutcome } : null,
        mode: 'update', changedKeys: Object.keys(userPatchData),
      });
    }
    const changedFields: string[] = [];
    if (patch.title !== undefined) { sets.push(`title=$${vals.push(patch.title)}`); }
    if (patch.teamId !== undefined) { sets.push(`team_id=$${vals.push(patch.teamId)}`); }
    // Те же проверки при правке: подменить ссылку на несуществующую можно и
    // здесь, и ошибка была бы такой же непонятной.
    await assertReferencesExist(acc, {
      projectId: patch.projectId,
      counterpartyId: patch.counterpartyId,
      teamId: patch.teamId,
      parentId: patch.parentId,
    }, actorViewer);
    if (patch.projectId !== undefined) { sets.push(`project_id=$${vals.push(patch.projectId)}`); }
    if (patch.counterpartyId !== undefined) { sets.push(`counterparty_id=$${vals.push(patch.counterpartyId)}`); }
    /*
     * Родитель. Поле было в схеме, но не применялось: привязать задачу к
     * «эпику» через API было нельзя — запрос проходил, изменений не было.
     *
     * Петлю проверяем до записи: задача, ставшая собственным предком, роняет
     * любой обход дерева — список подзадач, отчёты, перенос на доску.
     */
    if (patch.parentId !== undefined) {
      const parentId = patch.parentId;
      if (parentId != null) {
        if (parentId === id) {
          throw Object.assign(new Error('Задача не может быть подзадачей самой себя'), { status: 400 });
        }
        const loop = (await c.query(
          `WITH RECURSIVE up(id, parent_id, path) AS (
             SELECT id, parent_id, ARRAY[id] FROM records WHERE id = $1
             UNION ALL
             SELECT r.id, r.parent_id, up.path || r.id
               FROM records r
               JOIN up ON r.id = up.parent_id
              WHERE NOT (r.id = ANY(up.path))
           )
           SELECT 1 FROM up WHERE id = $2 LIMIT 1`,
          [parentId, id]
        )).rowCount;
        if (loop) {
          throw Object.assign(new Error('Так получится замкнутый круг: выбранная задача уже внутри этой'), { status: 400 });
        }
        const exists = (await c.query(
          'SELECT 1 FROM records WHERE id=$1 AND account_id=$2', [parentId, acc]
        )).rowCount;
        if (!exists) throw Object.assign(new Error('Родительская задача не найдена'), { status: 400 });
        // Вложить задачу в чужую — тоже правка родителя (GitLab #129, как при
        // создании). Тот же родитель, присланный формой повторно, — не перенос.
        if (cur.oldParentId == null || Number(cur.oldParentId) !== parentId) {
          await assertMayChangeTask(parentId, actorId);
          if (actorId != null) {
            await assertMayHandleTicket(parentId, { userId: actorId, role: await roleOfActor(actorId) });
          }
        }
      }
      // Вынуть подзадачу из родителя — тоже правка его состава (GitLab #129).
      if (cur.oldParentId != null && Number(cur.oldParentId) !== parentId) {
        await assertMayChangeTask(Number(cur.oldParentId), actorId);
        if (actorId != null) {
          await assertMayHandleTicket(Number(cur.oldParentId), { userId: actorId, role: await roleOfActor(actorId) });
        }
      }
      sets.push(`parent_id=$${vals.push(parentId)}`);
    }
    if (patch.authorId !== undefined) { sets.push(`author_id=$${vals.push(patch.authorId)}`); }
    if (patch.startAt !== undefined) { sets.push(`start_at=$${vals.push(patch.startAt)}`); }
    if (patch.dueAt !== undefined) { sets.push(`due_at=$${vals.push(patch.dueAt)}`); }
    let appliedAutoDueAt: string | undefined;
    if (patch.data !== undefined) {
      let merged = { ...(cur.data ?? {}), ...(userPatchData ?? {}) };
      changedFields.push(...Object.keys(userPatchData ?? {}));
      if (cur.objectTypeKey === 'task' && userPatchData && 'discipline' in userPatchData) {
        const prevDiscipline = (cur.data as Record<string, unknown> | null)?.discipline ?? null;
        const nextDiscipline = userPatchData.discipline ?? null;
        // Ручное изменение или снятие направления снимает метку автопереноса из тегов (#781),
        // даже если форма передала весь объект data со старым _disciplineSource.
        if (JSON.stringify(prevDiscipline) !== JSON.stringify(nextDiscipline)) {
          delete merged._disciplineSource;
          delete merged._disciplineFromTags;
        }
      }
      if (cur.objectTypeKey === 'task' && userPatchData && 'severity' in userPatchData) {
        const prevSev = normalizeSlaSeverity((cur.data as Record<string, unknown> | null)?.severity);
        const nextSev = normalizeSlaSeverity(userPatchData.severity);
        if (nextSev && nextSev !== prevSev) {
          const deadlineIso = autoSlaDeadlineIso
            ?? computeSeveritySlaDeadline(nextSev, new Date(), resolveOrgSlaTimeZone(await accountTimezone()))?.toISOString()
            ?? null;
          if (deadlineIso) {
            if (patch.dueAt === undefined && !cur.oldDueAt) {
              appliedAutoDueAt = deadlineIso;
              sets.push(`due_at=$${vals.push(deadlineIso)}`);
              changedFields.push('dueAt');
              merged.slaDeadlineAt = deadlineIso;
            } else if (!merged.slaDeadlineAt) {
              merged.slaDeadlineAt = deadlineIso;
            }
          }
          merged.slaSeverity = nextSev;
        } else if (prevSev && !nextSev) {
          if (!('slaDeadlineAt' in userPatchData)) delete merged.slaDeadlineAt;
          delete merged.slaSeverity;
        }
      }
      // Пересчёт calc-полей: intra-record синхронно; формулы на dataTag.* подтянут сводки.
      if (ot) {
        const calcValues = await computeCalcForRecord(ot, merged, id);
        merged = { ...merged, ...calcValues };
      }
      sets.push(`data=$${vals.push(JSON.stringify(merged))}`);
    }
    if (checkDeadlines && cur.objectTypeKey === 'task') {
      await assertTaskDeadlines(c, acc, {
        parentId: patch.parentId,
        dueAt: patch.dueAt !== undefined ? patch.dueAt : appliedAutoDueAt,
      }, {
        id, parentId: cur.oldParentId == null ? null : Number(cur.oldParentId), dueAt: cur.oldDueAt,
      });
    }
    if (sets.length || visibilityChange) {
      if (visibilityChange) changedFields.push('projectVisibility');
      sets.push('updated_at=now()');
      vals.push(id);
      await c.query(`UPDATE records SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals);
      // Клиент обращения (0131): организация обращения следует за человеком.
      if (patch.counterpartyId !== undefined && head?.typeKey === 'contact') await syncContactTickets(c, acc, id);
      if (patch.counterpartyId != null && head?.typeKey === 'ticket') await afterTicketCounterparty(c, acc, id);
      await emit(c, { accountId: acc, aggregateType: 'record', aggregateId: id, type: 'record.updated',
        payload: { changed: changedFields }, actorId });
      // Аудит «было→стало»: фиксируем изменения поименно в ленте (type='field_change').
      // Метки полей берём из метамодели; пустые/одинаковые значения не логируем.
      const labelByKey = new Map((ot?.fields ?? []).map((f) => [f.key, f.name]));
      const changes: { key: string; label: string; old: unknown; new: unknown }[] = [];
      if (visibilityChange && JSON.stringify(visibilityChange.before) !== JSON.stringify(visibilityChange.after)) {
        changes.push({ key: 'projectVisibility', label: 'Видимость проекта', old: visibilityChange.before, new: visibilityChange.after });
      }
      if (patch.title !== undefined && patch.title !== cur.oldTitle) {
        changes.push({ key: 'title', label: 'Название', old: cur.oldTitle ?? '', new: patch.title });
      }
      /**
       * Сроки, проект и команда меняются молча.
       *
       * В историю попадали только название и поля из data, поэтому вопрос
       * «кто и когда двигал дедлайн» ответа не имел. Для отчётов по разработке
       * это основа: без записи переносов не посчитать ни предсказуемость, ни
       * качество планирования, а восстановить задним числом нечего.
       */
      const iso = (v: unknown): string | null => (v ? new Date(String(v)).toISOString() : null);
      const SYSTEM_FIELDS: ReadonlyArray<{ key: keyof RecordUpdate; label: string; before: unknown }> = [
        { key: 'dueAt', label: 'Срок', before: iso(cur.oldDueAt) },
        { key: 'startAt', label: 'Старт', before: iso(cur.oldStartAt) },
        { key: 'projectId', label: 'Проект', before: cur.oldProjectId ?? null },
        { key: 'teamId', label: 'Команда', before: cur.oldTeamId ?? null },
        { key: 'authorId', label: 'Постановщик', before: cur.oldAuthorId ?? null },
      ];

      const oldData = (cur.data ?? {}) as Record<string, unknown>;
      for (const k of Object.keys(userPatchData ?? {})) {
        const before = oldData[k]; const after = (userPatchData as Record<string, unknown>)[k];
        if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) {
          changes.push({ key: k, label: labelByKey.get(k) ?? k, old: before ?? null, new: after ?? null });
        }
      }
      for (const f of SYSTEM_FIELDS) {
        const next = f.key === 'dueAt' && patch.dueAt === undefined && appliedAutoDueAt !== undefined
          ? appliedAutoDueAt
          : (patch as Record<string, unknown>)[f.key as string];
        if (next === undefined) continue;
        const after = f.key === 'dueAt' || f.key === 'startAt' ? iso(next) : (next ?? null);
        if (JSON.stringify(f.before ?? null) === JSON.stringify(after ?? null)) continue;
        changes.push({ key: String(f.key), label: f.label, old: f.before ?? null, new: after ?? null });
      }

      if (changedFields.length) {
        // Глобальные сценарии используют список переданных полей. Проектные правила
        // сверяются с теми же фактическими изменениями, что попадают в историю.
        const actualChanged = changes.map(change => change.key);
        await emit(c, { accountId: acc, aggregateType: 'record', aggregateId: id, type: 'record.field_changed',
          payload: { recordId: id, changed: changedFields, actualChanged }, actorId });
      }

      if (changes.length) {
        await c.query(
          `INSERT INTO record_actions (record_id, author_id, type, payload)
           VALUES ($1,$2,'field_change',$3)`,
          [id, actorId, JSON.stringify({ changes })]
        );
      }

      if (cur.objectTypeKey === 'project' || (cur.objectTypeKey === 'task' && patch.projectId !== undefined)) {
        await logProjectMutationChanges(c, {
          accountId: acc,
          recordId: id,
          actorId,
          objectTypeKey: cur.objectTypeKey,
          oldTitle: cur.oldTitle ?? null,
          oldDueAt: cur.oldDueAt,
          oldStartAt: cur.oldStartAt,
          oldProjectId: cur.oldProjectId,
          oldAuthorId: cur.oldAuthorId,
          oldData,
          patch,
          userPatchData,
        });
      }
    }
    if (cur.objectTypeKey === 'meeting') await syncCalendarFromMeetingRecord(id, c);
    if (cur.objectTypeKey === 'task' && userPatchData !== undefined) {
      const releaseVal = extractReleaseValue(userPatchData);
      if (releaseVal !== null) {
        const effectiveProjectId = patch.projectId !== undefined ? (patch.projectId ?? null) : (cur.oldProjectId == null ? null : Number(cur.oldProjectId));
        await syncTaskToReleaseBoard(id, releaseVal, actorId, { client: c, accountId: acc, projectId: effectiveProjectId });
      }
    }
  });
}

/** Дублировать запись: новая запись того же типа с «(копия)» в названии, теми же
 *  данными (calc пересчитываются createRecord'ом), исполнителями и ссылками;
 *  статус — начальный статус типа. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function cloneRecord(id: number, actorId: number | null, viewer: Viewer): Promise<any> {
  return withRecordActor(actorId, () => cloneRecordInPermissionContext(id, actorId, viewer));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function cloneRecordInPermissionContext(id: number, actorId: number | null, viewer: Viewer): Promise<any> {
  const src = await getRecord(id, viewer);
  if (!src) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  const s = src as Record<string, unknown> & {
    objectTypeKey: string;
    title?: string;
    teamId?: number | null;
    projectId?: number | null;
    counterpartyId?: number | null;
    parentId?: number | null;
    data?: Record<string, unknown> | null;
  };
  const projectId = s.objectTypeKey === 'project' ? s.projectId : await projectForRecordClone(id, s);
  const sourceHasPage = await hasRecordPage(id);
  const now = new Date();
  const input: CreationRecord = {
    objectTypeKey: s.objectTypeKey,
    title: `${s.title || 'Без названия'} (копия)`,
    // Чек-лист без отметок и без паспорта исходной (_planfixId, _commits…) —
    // GitLab #83, record-clone.ts. Если у источника есть страница record_pages,
    // копируем её ниже и не тянем устаревшее импортированное описание (#542).
    data: cloneableData(s.data ?? null, { hasRecordPage: sourceHasPage }),
    // Срок, начало и исполнители — как у исходной (жучок №207: без них копия
    // задачи упиралась в правило «срок и исполнитель обязательны»). Прошедший
    // срок становится сегодняшним: копия не рождается просроченной (GitLab #83).
    ...cloneScheduleAndPeople(s as CloneSource, actorId, {
      now, endOfToday: endOfZonedDay(now, await datesTimeZone(actorId)),
    }),
    // Статус не копируем: копия — новая запись и начинает с начального статуса
    // типа. Было (жучок №162): копия закрытой сделки рождалась «Неуспешно» и
    // сразу попадала в проигранные отчёта по воронке.
    ...(s.teamId != null ? { teamId: s.teamId } : {}),
    ...(projectId != null ? { projectId } : {}),
    ...(s.counterpartyId != null ? { counterpartyId: s.counterpartyId } : {}),
    ...(s.parentId != null ? { parentId: s.parentId } : {}),
    ...(s.objectTypeKey === 'project' ? { projectVisibility: { mode: 'private' as const, userIds: [] } } : {}),
    [finishRecordCreation]: async (c, recId) => {
      const acc = await accountId();
      const copied = await copyRecordPageInTx(c, acc, id, recId, actorId);
      if (copied && !sourceHasPage) {
        await c.query(
          `UPDATE records
              SET data = data - '_weeekDescription' - '_planfixDescription' - '_backlogDescription'
            WHERE id = $1 AND account_id = $2`,
          [recId, acc],
        );
      }
    },
  };
  const created = await createRecord(input, actorId);
  return getRecord(created.id, viewer);
}
