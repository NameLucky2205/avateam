import type pg from 'pg';
import { t, type TaskReturnReason } from '@avateam/shared';
import { tx } from '../db.js';
import { emit } from '../events.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import { applyTicketDeadline, resumeTicketDeadline } from '../helpdesk/sla.js';
import { notifyTicketsOnDevTaskDone } from '../helpdesk/dev-feedback.js';
import type { Role } from '../auth/sessions.js';
import { followStatusOnBoards } from '../dev/status-follow.js';
import { notifyBlockedRecordsOnBlockerClosed } from '../dev/blocker-notify.js';
import { enforceReturnReason } from '../dev/return-reason.js';
import { formatDecisionNeededMessage, formatTaskReturnedMessage } from '../dev/dev-notifications.js';
import { isCompletingTransition, logCloseWithOpenBlockers } from '../dev/blocked-close.js';
import { logEarlyClose } from '../dev/early-close.js';
import {
  defaultResolutionForStatus,
  normalizeTaskResolution,
  type TaskResolution,
} from '../dev/task-resolution.js';
import { evaluateSlaOutcomeOnClose } from '../dev/severity-sla.js';
import { parseRecurrence, spawnRecurringCopy } from '../record-recurrence.js';
import { logCascadeClose, maybeAutoCloseParent } from '../record-cascade.js';
import { datesTimeZone } from '../user-timezone.js';
import { assertDealRules } from '../crm/deal-rules.js';
import { withRecordActor } from './scope.js';
import { assertMayChangeTask } from './rights.js';
import { watcherUserIds } from './assignees.js';
import { recordForActor } from './read.js';

/** Опции смены статуса: комментарий перехода, роль актора (гварды), silent (без уведомлений). */
export interface SetStatusOpts {
  comment?: string;
  role?: Role;
  silent?: boolean;
  /**
   * Служебный переход, которого человек не выбирал: объединённое обращение
   * закрывается само (records-merge.ts, GitLab #90). Граф переходов и гварды
   * ролей к нему не применяются — иначе процесс без перехода «Новое → Закрыто»
   * оставлял бы влитый дубль висеть в очереди со сроком SLA.
   */
  system?: boolean;
  /** Подзадачу закрывают вместе с этим родителем — след в её ленте (record-cascade.ts). */
  cascadeFrom?: number;
  /** Внутренняя защита от циклов при каскадном автозакрытии родителей (GitLab #334). */
  autoCloseVisited?: ReadonlySet<number>;
  /** Сохранить эффекты исходного перехода при служебном автозакрытии родителя. */
  cascadeTaskEffects?: boolean;
  /** Итог закрытия задачи (GitLab #332): done / wont_do / duplicate / cannot_reproduce. */
  resolution?: TaskResolution;
  /** Карточка едет и в колонку без статуса — по значению колонки (GitLab #384, события кода по схеме выкладки). */
  byColumnStage?: boolean;
  /** Кому о переходе не сообщать: их известят отдельно или просили не извещать. */
  quietUserIds?: readonly number[];
  /** Причина возврата задачи с проверки или из закрытых (GitLab #404). */
  returnReason?: TaskReturnReason;
  returnNote?: string;
  /**
   * Внутренний флаг для процессных переходов (закрытие спринта, восстановление
   * из архива бэклога или из отклонённых), где причина уже зафиксирована самой
   * операцией. Из HTTP/MCP-схем не принимается.
   */
  skipReturnReason?: boolean;
}

export async function setStatus(
  id: number, statusKey: string, actorId: number | null, opts: SetStatusOpts = {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  return opts.system ? setStatusInPermissionContext(id, statusKey, actorId, opts)
    : withRecordActor(actorId, () => setStatusInPermissionContext(id, statusKey, actorId, opts));
}

async function setStatusInPermissionContext(
  id: number, statusKey: string, actorId: number | null, opts: SetStatusOpts = {}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
  await tx((c) => setStatusInTransaction(c, id, statusKey, actorId, opts));
  return recordForActor(id, actorId);
}

/** Перенос и смена статуса должны откатываться вместе при запрете перехода. */
export async function setStatusInTransaction(
  c: pg.PoolClient, id: number, statusKey: string, actorId: number | null, opts: SetStatusOpts = {}
): Promise<void> {
  return opts.system ? setStatusInTransactionInPermissionContext(c, id, statusKey, actorId, opts)
    : withRecordActor(actorId, () => setStatusInTransactionInPermissionContext(c, id, statusKey, actorId, opts));
}

async function setStatusInTransactionInPermissionContext(
  c: pg.PoolClient, id: number, statusKey: string, actorId: number | null, opts: SetStatusOpts = {}
): Promise<void> {
  // The trusted internal system path carries attribution, not a human grant.
  // HTTP/MCP never accept this option; their transitions keep normal rights.
  if (!opts.system) await assertMayChangeTask(id, actorId);
  const acc = await accountId();
  const cur = (await c.query(
    `SELECT r.status_id, s.key AS status_key, s.active AS status_active, s.position AS status_position,
            r.title, r.data, r.object_type_id, r.team_id,
            r.due_at, r.parent_id, r.sla_deadline_at, r.sla_warning_at, r.sla_paused_at, r.sla_paused_seconds,
            ot.status_set_id, ot.key AS type_key
       FROM records r
       JOIN object_types ot ON ot.id=r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id=$1`, [id]
  )).rows[0];
  if (!cur) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  const target = (await c.query(
    // key берём явно: без него target.key был undefined — и в истории
    // (payload.toKey), и в синхронизации колонки доски.
    'SELECT id, key, name, active, position, outcome, time_limit_minutes AS "timeLimit" FROM statuses WHERE status_set_id=$1 AND key=$2',
    [cur.status_set_id, statusKey]
  )).rows[0];
  if (!target) throw Object.assign(new Error('Неизвестный статус'), { status: 400 });
  // Граф переходов (Ф1): если для набора заданы переходы — переход должен быть разрешён.
  // Берём самый специфичный матчащий переход (приоритет: конкретный from над wildcard)
  // — из него же читаем гварды require_comment/allowed_roles.
  const isChanging = Number(cur.status_id) !== Number(target.id);
  if (actorId != null && !opts.system && isChanging) {
    assertDealRules({ typeKey: cur.type_key, data: cur.data ?? {}, status: target, mode: 'status' });
  }
  const hasGraph = (await c.query('SELECT 1 FROM status_transitions WHERE status_set_id=$1 LIMIT 1', [cur.status_set_id])).rowCount;
  if (hasGraph && isChanging && !opts.system) {
    const tr = (await c.query(
      `SELECT require_comment AS "requireComment", allowed_roles AS "allowedRoles"
         FROM status_transitions
        WHERE status_set_id=$1 AND to_status_id=$2 AND (from_status_id=$3 OR from_status_id IS NULL)
        ORDER BY (from_status_id IS NULL) ASC
        LIMIT 1`,
      [cur.status_set_id, target.id, cur.status_id]
    )).rows[0] as { requireComment: boolean; allowedRoles: string[] | null } | undefined;
    if (!tr) {
      // Запись в статусе вне графа (ни одного входящего и ни одного исходящего ребра —
      // например, архивный/унаследованный статус или запись без статуса) не должна быть
      // заперта навсегда (#466). Терминальные статусы графа (с входящими рёбрами, но без
      // исходящих) остаются заблокированными.
      const curInGraph = cur.status_id == null ? 0 : (await c.query(
        `SELECT 1 FROM status_transitions
          WHERE status_set_id=$1 AND (from_status_id=$2 OR to_status_id=$2)
          LIMIT 1`,
        [cur.status_set_id, cur.status_id]
      )).rowCount;
      if (curInGraph) {
        throw Object.assign(new Error('Переход в этот статус недоступен по процессу'), { status: 400 });
      }
    } else {
      // Гвард ролей: если перечень задан и непуст — роль актора должна в него входить.
      const roles = tr.allowedRoles ?? [];
      if (roles.length > 0 && (!opts.role || !roles.includes(opts.role))) {
        throw Object.assign(new Error('Этот переход недоступен вашей роли'), { status: 403 });
      }
      // Гвард комментария: при require_comment нужен непустой комментарий перехода.
      if (tr.requireComment && !opts.comment?.trim()) {
        throw Object.assign(new Error('Для этого перехода требуется комментарий'), { status: 400 });
      }
    }
  }
  // Правило возврата с проверки или из закрытых (GitLab #404): вернуть чужую
  // задачу без причины нельзя ни через карточку, ни через доску, список или MCP.
  const returnCheck = isChanging && !opts.skipReturnReason
    ? await enforceReturnReason(c, {
        recordId: id,
        typeKey: cur.type_key,
        from: {
          key: cur.status_key ?? null,
          active: cur.status_active ?? null,
          position: cur.status_position == null ? null : Number(cur.status_position),
        },
        to: {
          key: target.key,
          active: target.active ?? null,
          position: target.position == null ? null : Number(target.position),
        },
        actorId,
        system: opts.system,
        returnReason: opts.returnReason,
        returnNote: opts.returnNote,
      })
    : { isReturn: false, resolved: null };
  // Смена статуса сбрасывает отсчёт дуэлл-тайма (status_since), флаг SLA-уведомления
  // и пересчитывает дедлайн SLA: now()+лимит целевого статуса (NULL если лимита нет).
  //
  // Только при НАСТОЯЩЕЙ смене. Было (жучок №208, GitLab #52): повторный выбор
  // того же статуса проходил тем же UPDATE — срок ответа отодвигался на новый
  // лимит, флаг «линии сообщили» гас, и эскалация руководителям
  // (helpdesk/escalation.ts требует sla_notified_at) молча отменялась. Один
  // клик по «Новое» у просроченного ничьего обращения прятал его от руководства.
  const curData = (cur.data && typeof cur.data === 'object' ? cur.data : {}) as Record<string, unknown>;
  const taskEffects = !opts.system || opts.cascadeTaskEffects === true;
  const explicitResolution = normalizeTaskResolution(opts.resolution);
  const existingResolution = normalizeTaskResolution(curData.resolution);
  const effectiveResolution: TaskResolution | null = target.active === false
    ? (explicitResolution
        ?? existingResolution
        ?? (cur.type_key === 'task' && taskEffects
          ? defaultResolutionForStatus(target.key, target.active)
          : null))
    : null;
  const shouldClearResolution = isChanging && target.active !== false && 'resolution' in curData;
  const slaClosePatch = isChanging && cur.type_key === 'task' && target.active === false
    ? evaluateSlaOutcomeOnClose(curData, cur.due_at)
    : null;
  const shouldClearSlaOutcome = isChanging && cur.type_key === 'task' && target.active !== false
    && ('slaOutcome' in curData || 'slaClosedAt' in curData);

  const enteringWaiting = isChanging && cur.type_key === 'ticket' && target.key === 'waiting' && cur.status_key !== 'waiting';
  const leavingWaiting = isChanging && cur.type_key === 'ticket' && cur.status_key === 'waiting' && target.key !== 'waiting' && cur.sla_paused_at != null;
  let resumedActiveSla = false;
  if (leavingWaiting && target.active !== false && cur.sla_deadline_at != null) {
    // Возобновляем остаток рабочего SLA только при возврате в тот же статус,
    // из которого обращение ушло в «waiting». При выходе в другой активный статус
    // (например, new → waiting → in_progress) ниже применится лимит нового статуса (#469).
    const prior = (await c.query<{ fromKey: string | null; fromId: string | number | null }>(
      `SELECT payload->>'fromKey' AS "fromKey",
              CASE WHEN payload->>'from' ~ '^[0-9]+$' THEN (payload->>'from')::bigint END AS "fromId"
         FROM record_actions
        WHERE record_id = $1
          AND type = 'status_change'
          AND NOT is_deleted
          AND payload->>'toKey' = 'waiting'
        ORDER BY id DESC
        LIMIT 1`,
      [id],
    )).rows[0];
    resumedActiveSla = !prior
      || (prior.fromKey != null ? prior.fromKey === target.key : Number(prior.fromId) === Number(target.id));
  }

  if (isChanging) {
    const dataSet: Record<string, string> = {};
    const dataRemove: string[] = [];
    if (effectiveResolution) {
      dataSet.resolution = effectiveResolution;
    } else if (shouldClearResolution) {
      dataRemove.push('resolution');
    }
    if (slaClosePatch) {
      dataSet.slaOutcome = slaClosePatch.slaOutcome;
      dataSet.slaClosedAt = slaClosePatch.slaClosedAt;
    } else if (shouldClearSlaOutcome) {
      dataRemove.push('slaOutcome', 'slaClosedAt');
    }
    if (returnCheck.resolved) {
      dataSet.lastReturnReason = returnCheck.resolved.reason;
      dataSet.lastReturnedAt = new Date().toISOString();
      if (returnCheck.resolved.note) {
        dataSet.lastReturnNote = returnCheck.resolved.note;
      } else if ('lastReturnNote' in curData) {
        dataRemove.push('lastReturnNote');
      }
    } else if (cur.type_key === 'task' && (target.key === 'review' || target.active === false)) {
      for (const k of ['lastReturnReason', 'lastReturnNote', 'lastReturnedAt']) {
        if (k in curData) dataRemove.push(k);
      }
    }

    const hasDataSet = Object.keys(dataSet).length > 0;
    const hasDataPatch = hasDataSet || dataRemove.length > 0;
    if (enteringWaiting) {
      // Пауза SLA при переводе тикета в «Ожидание»: фиксируем sla_paused_at и не обнуляем дедлайн.
      const updateParams: unknown[] = [target.id, id];
      let dataClause = '';
      if (hasDataPatch) {
        let dataExpr = `COALESCE(data, '{}'::jsonb)`;
        for (const key of dataRemove) dataExpr = `(${dataExpr} - '${key}')`;
        if (hasDataSet) {
          updateParams.push(JSON.stringify(dataSet));
          dataExpr = `(${dataExpr} || $${updateParams.length}::jsonb)`;
        }
        dataClause = `, data = ${dataExpr}`;
      }
      await c.query(
        `UPDATE records
            SET status_id=$1, status_since=now(), updated_at=now(),
                sla_paused_at = COALESCE(sla_paused_at, now())${dataClause}
          WHERE id=$2`,
        updateParams
      );
    } else if (resumedActiveSla) {
      // Выход из «Ожидания» в тот же активный статус: накапливаем длительность паузы,
      // снимаем sla_paused_at и пересчитываем дедлайн/предупреждение в рабочих минутах графика SLA (#469).
      const updateParams: unknown[] = [target.id, id];
      let dataClause = '';
      if (hasDataPatch) {
        let dataExpr = `COALESCE(data, '{}'::jsonb)`;
        for (const key of dataRemove) dataExpr = `(${dataExpr} - '${key}')`;
        if (hasDataSet) {
          updateParams.push(JSON.stringify(dataSet));
          dataExpr = `(${dataExpr} || $${updateParams.length}::jsonb)`;
        }
        dataClause = `, data = ${dataExpr}`;
      }
      const resumedRow = (await c.query<{ resumedAt: Date | string }>(
        `UPDATE records
            SET status_id=$1, status_since=now(), sla_notified_at=NULL, updated_at=now(),
                sla_paused_seconds = COALESCE(sla_paused_seconds, 0) + GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - sla_paused_at)))::int),
                sla_paused_at = NULL${dataClause}
          WHERE id=$2
          RETURNING updated_at AS "resumedAt"`,
        updateParams
      )).rows[0];
      await resumeTicketDeadline(c, acc, id, {
        pausedAt: cur.sla_paused_at,
        resumedAt: resumedRow?.resumedAt ?? new Date(),
        deadlineAt: cur.sla_deadline_at,
        warningAt: cur.sla_warning_at ?? null,
      });
    } else if (leavingWaiting) {
      // Выход из «Ожидания» в закрытый статус или при отсутствующем дедлайне: фиксируем накопленную паузу и пересчитываем срок.
      const updateParams: unknown[] = [target.id, id, target.timeLimit ?? null];
      let dataClause = '';
      if (hasDataPatch) {
        let dataExpr = `COALESCE(data, '{}'::jsonb)`;
        for (const key of dataRemove) dataExpr = `(${dataExpr} - '${key}')`;
        if (hasDataSet) {
          updateParams.push(JSON.stringify(dataSet));
          dataExpr = `(${dataExpr} || $${updateParams.length}::jsonb)`;
        }
        dataClause = `, data = ${dataExpr}`;
      }
      await c.query(
        `UPDATE records
            SET status_id=$1, status_since=now(), sla_notified_at=NULL, updated_at=now(),
                sla_paused_seconds = COALESCE(sla_paused_seconds, 0) + GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - sla_paused_at)))::int),
                sla_paused_at = NULL,
                sla_deadline_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(mins => $3::int) END${dataClause}
          WHERE id=$2`,
        updateParams
      );
    } else if (hasDataPatch) {
      let dataExpr = `COALESCE(data, '{}'::jsonb)`;
      for (const key of dataRemove) {
        dataExpr = `(${dataExpr} - '${key}')`;
      }
      const updateParams: unknown[] = [target.id, id, target.timeLimit ?? null];
      if (hasDataSet) {
        updateParams.push(JSON.stringify(dataSet));
        dataExpr = `(${dataExpr} || $${updateParams.length}::jsonb)`;
      }
      await c.query(
        `UPDATE records
            SET status_id=$1, status_since=now(), sla_notified_at=NULL, updated_at=now(),
                sla_deadline_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(mins => $3::int) END,
                data = ${dataExpr}
          WHERE id=$2`,
        updateParams
      );
    } else {
      await c.query(
        `UPDATE records
            SET status_id=$1, status_since=now(), sla_notified_at=NULL, updated_at=now(),
                sla_deadline_at = CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(mins => $3::int) END
          WHERE id=$2`,
        [target.id, id, target.timeLimit ?? null]
      );
    }
  } else if (explicitResolution && target.active === false) {
    await c.query(
      `UPDATE records
          SET data = COALESCE(data, '{}'::jsonb) || jsonb_build_object('resolution', $1::text),
              updated_at = now()
        WHERE id = $2`,
      [explicitResolution, id]
    );
  }
  /**
   * Переход в тот же статус в историю не пишем: восемь записей из
   * восемнадцати на боевом — это «из статуса 2 в статус 2». Такие строки
   * ломают любой расчёт времени в статусе и числа возвратов.
   *
   * В payload кладём и номер, и ключ, и признак завершённости: наборы
   * статусов переименовывают и пересоздают, а история должна оставаться
   * читаемой через год.
   */
  if (Number(cur.status_id) !== Number(target.id)) {
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, payload)
       VALUES ($1,$2,'status_change',$3)`,
      [id, actorId, JSON.stringify({
        from: cur.status_id,
        to: target.id,
        fromKey: cur.status_key ?? null,
        toKey: target.key,
        toActive: target.active ?? null,
        ...(effectiveResolution ? { resolution: effectiveResolution } : {}),
        ...(slaClosePatch ? { slaOutcome: slaClosePatch.slaOutcome } : {}),
        ...(returnCheck.resolved ? {
          returnReason: returnCheck.resolved.reason,
          ...(returnCheck.resolved.note ? { returnNote: returnCheck.resolved.note } : {}),
        } : {}),
      })]
    );
  }
  /**
   * Карточка на доске едет следом за статусом.
   *
   * Перенос карточки статус менял, а обратной связи не было: задачу
   * закрывали, а она оставалась висеть в «Бэклоге» — доска показывала одно,
   * карточка другое.
   *
   * Двигаем размещение на КАЖДОЙ доске, где у записи есть карточка и есть
   * колонка с этим статусом. Раньше правилось только первичное: задача,
   * стоящая и на своей доске, и на общей (обзор проекта, разбор аудита),
   * закрывалась на одной и оставалась в «Бэклоге» на другой — ровно та же
   * рассинхронизация, только между досками.
   *
   * Карточку в подходящей колонке не трогаем вовсе. На досках, пришедших из
   * переноса, один статус нередко стоит у нескольких колонок сразу («Бэклог»,
   * «В работе», «Готово» — все `in_progress`), и прежнее условие «колонка не
   * та, в которой карточка» выбирало из них любую: человек перекладывал
   * задачу, а она уезжала обратно или в соседнюю колонку сама. Отсюда и
   * «задача пропала с доски» — она находилась не там, где её оставили.
   *
   * Двигаем, только когда статус текущей колонки РАЗОШЁЛСЯ с новым, и всегда
   * в первую подходящую по порядку — чтобы результат не зависел от плана
   * запроса.
   *
   * Пишем прямо в размещение, без вызова переноса: тот сам меняет статус, и
   * получилось бы кольцо.
   *
   * Доска вправе от этого отказаться (boards.move_on_status). Там, где у
   * команды свой маршрут — «Found bugs» → «Reviewed bugs» → «Need to check» —
   * автоматический переезд ломает раскладку: карточку положили в свою
   * колонку, а она уехала в первую, совпавшую по статусу. Жучок №55:
   * «перенос должен быть по настраиваемым правилам, а не сам по себе».
   * Запрос — в dev/status-follow.ts: его же зовут сценарии (жучок №217).
   */
  await followStatusOnBoards(c, id, target.key, actorId, opts.byColumnStage);

  if (isChanging && opts.cascadeFrom != null) await logCascadeClose(c, id, opts.cascadeFrom, actorId);
  // Завершили при открытом блокере — след в ленте. Здесь, а не в маршрутах:
  // через эту функцию идут карточка, список, пакет, доска, MCP и вебхук GitLab,
  // и предупреждение браузера видел не каждый из них (dev/blocked-close.ts).
  if (isChanging && isCompletingTransition(cur.type_key, { active: cur.status_active }, target)) {
    await logCloseWithOpenBlockers(c, acc, id, actorId);
    await logEarlyClose(c, id, actorId);
  }
  // Комментарий перехода / причины возврата (GitLab #404) — отдельным действием ленты.
  const trComment = opts.comment?.trim();
  if (returnCheck.resolved) {
    const returnText = trComment
      ? `Возврат (${returnCheck.resolved.formatted}): ${trComment}`
      : `Возврат: ${returnCheck.resolved.formatted}`;
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1,$2,'comment',$3,$4)`,
      [id, actorId, returnText, JSON.stringify({
        by: 'user',
        viaStatus: target.id,
        kind: 'return_reason',
        returnReason: returnCheck.resolved.reason,
        ...(returnCheck.resolved.note ? { returnNote: returnCheck.resolved.note } : {}),
      })]
    );
  } else if (trComment) {
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload)
       VALUES ($1,$2,'comment',$3,$4)`,
      [id, actorId, trComment, JSON.stringify({ by: 'user', viaStatus: target.id })]
    );
  }
  // Событие и уведомления — только при настоящей смене статуса.
  //
  // Перенос карточки на доске сам меняет статус, а следом тот же статус
  // ставил интерфейс — и на одно действие человека приходило два одинаковых
  // уведомления с разницей в двадцать миллисекунд. В выдаче их набиралось до
  // сорока процентов.
  if (isChanging) {
    await emit(c, { accountId: acc, aggregateType: 'record', aggregateId: id, type: 'record.status_changed',
      payload: { recordId: id, fromStatusId: cur.status_id, toStatusId: target.id }, actorId });

    // Уведомления исполнителям (кроме инициатора). silent (импорт/batch) — подавляем.
    // Одно событие → одно уведомление (#431): при возврате с проверки или из закрытых
    // вместо общего 'status' уходит адресное 'task_returned' (с причиной #404); при
    // переводе задачи «На проверку» постановщик получает 'decision_needed' без дубля 'status'.
    if (!opts.silent) {
      const recipients = (await watcherUserIds(c, id, actorId ?? undefined)).filter((uid) => !opts.quietUserIds?.includes(uid));
      if (returnCheck.isReturn) {
        const text = formatTaskReturnedMessage(
          String(cur.title ?? ''),
          String(target.name ?? target.key),
          returnCheck.resolved?.reason ?? null,
          returnCheck.resolved?.note ?? null,
        );
        await notifyMany(acc, recipients, 'task_returned', text, id, c);
      } else if (cur.type_key === 'task' && target.key === 'review') {
        const author = (await c.query(
          'SELECT author_id AS "authorId" FROM records WHERE id = $1', [id]
        )).rows[0] as { authorId: number | null } | undefined;
        const authorId = author?.authorId ?? null;
        const notifyAuthorDecision = authorId != null
          && authorId !== actorId
          && !opts.quietUserIds?.includes(authorId);
        if (notifyAuthorDecision) {
          await notifyMany(acc, [authorId], 'decision_needed', formatDecisionNeededMessage(String(cur.title ?? '')), id, c);
        }
        const statusRecipients = notifyAuthorDecision ? recipients.filter((uid) => uid !== authorId) : recipients;
        await notifyMany(acc, statusRecipients, 'status', t('Статус изменён: «{title}» → {status}', { title: String(cur.title ?? ''), status: String(target.name ?? '') }), id, c);
      } else {
        await notifyMany(acc, recipients, 'status', t('Статус изменён: «{title}» → {status}', { title: String(cur.title ?? ''), status: String(target.name ?? '') }), id, c);
      }

      /*
       * Постановщику сообщают, что его задачу закрыли.
       *
       * Уведомление о статусе уходило только исполнителям: тот, кто задачу
       * поставил, о её выполнении не узнавал вовсе — при том что ждёт именно
       * он. Шлём при переходе в конечный статус. Жучок №44.
       */
      if (target.active === false) {
        const author = (await c.query(
          'SELECT author_id AS "authorId" FROM records WHERE id = $1', [id]
        )).rows[0] as { authorId: number | null } | undefined;
        const authorId = author?.authorId ?? null;
        if (authorId != null && authorId !== actorId && !recipients.includes(authorId) && !opts.quietUserIds?.includes(authorId)) {
          await notifyMany(acc, [authorId], 'status',
            t('Вашу задачу закрыли: «{title}» → {status}', { title: String(cur.title ?? ''), status: String(target.name ?? '') }), id, c);
        }
        // Уведомляем исполнителей задач, которые ждали этот блокер (GitLab #335).
        if (taskEffects && cur.status_active !== false) {
          await notifyBlockedRecordsOnBlockerClosed(c, acc, { id, title: String(cur.title ?? '') }, actorId);
          if (cur.type_key === 'task' && target.key !== 'cancelled') {
            await notifyTicketsOnDevTaskDone(c, acc, {
              id,
              title: String(cur.title ?? ''),
              data: curData,
              actorId,
            });
          }
        }
      }
    }
  }

  if (isChanging && !enteringWaiting && !resumedActiveSla) await applyTicketDeadline(c, acc, id);
  // Тихий режим — импорт и пакетная смена: там переводит не «взявший в работу».
  if (isChanging && !opts.silent) await assignTakerIfNobody(c, id, cur, target.key, actorId);

  // Повторяющиеся задачи: завершение (переход в неактивный статус) + валидное
  // правило повтора → следующая копия (record-recurrence.ts). Повторная отметка
  // того же статуса копию не плодит; повторное закрытие после возврата в
  // работу — тоже: копия от этой записи уже есть (GitLab #82).
  if (isChanging && target.active === false) {
    const recurrence = parseRecurrence((cur.data ?? {}) as Record<string, unknown>);
    if (recurrence) {
      await spawnRecurringCopy(c, acc, id, recurrence, actorId, await datesTimeZone(actorId));
    }
  }

  // Автозакрытие родителя при закрытии последней открытой подзадачи (GitLab #334).
  // При нисходящем каскаде (cascadeFrom != null) вверх не идём — родитель уже
  // закрывается вызывающим.
  if (isChanging && target.active === false && opts.cascadeFrom == null && cur.parent_id != null) {
    const visited = new Set(opts.autoCloseVisited);
    visited.add(id);
    const parentId = Number(cur.parent_id);
    await maybeAutoCloseParent(c, {
      accountId: acc,
      parentId,
      triggerChildId: id,
      actorId,
      visited,
      transitionParent: (nextParentId, nextStatusKey, nextVisited) =>
        setStatusInTransaction(c, nextParentId, nextStatusKey, actorId, {
          system: true,
          silent: opts.silent,
          cascadeTaskEffects: taskEffects,
          autoCloseVisited: nextVisited,
        }),
    });
  }
}

/** Статус, переход в который значит «взял задачу в работу». */
const IN_PROGRESS_KEY = 'in_progress';

/**
 * Взял в работу задачу без исполнителя — стал её исполнителем.
 *
 * Задачу переводили в «В работе» без исполнителя (лентой «Иван · сменил
 * статус: Новая → В работе»), и она не попадала ни в чьи «Мои задачи»,
 * «Сегодня» и KPI: на боевом 11 таких «В работе» из 74 открытых без
 * исполнителя (жучок №130). Правило «у задачи обязателен исполнитель» при
 * смене статуса не проверялось вовсе — ни формой, ни сервером.
 *
 * Запрещать переход не стали: доску двигают перетаскиванием, и отказ на
 * перетаскивании выглядит поломкой. Исполнителем становится тот, кто перевёл, —
 * так же, как «Взять в работу» у обращения. Не трогаем переходы без
 * человека (сценарии, система), тихие (импорт, пакет с silent) и внешние
 * учётки клиентов.
 *
 * Задачи «Разработки» сначала были исключением («исполнителя назначают на
 * планировании»), и на боевом скопилось 11 задач «Разработки» «В работе» без
 * исполнителя (#60587, #60614–#60640). Решение владельца 21.10.2026: правило
 * одно для всех задач; старые разобраны миграцией 0211.
 */
async function assignTakerIfNobody(
  c: pg.PoolClient, recordId: number,
  cur: { type_key: string }, targetKey: string, actorId: number | null,
): Promise<void> {
  if (actorId == null || cur.type_key !== 'task' || targetKey !== IN_PROGRESS_KEY) return;
  const hasAssignee = (await c.query(
    `SELECT 1 FROM record_assignees WHERE record_id=$1 AND role='assignee' LIMIT 1`, [recordId]
  )).rowCount;
  if (hasAssignee) return;
  const actor = (await c.query(
    `SELECT NULLIF(btrim(COALESCE(name,'') || ' ' || COALESCE(surname,'')), '') AS name, kind
       FROM users WHERE id=$1`, [actorId]
  )).rows[0] as { name: string | null; kind: string } | undefined;
  if (!actor || actor.kind === 'client') return;
  await c.query(
    `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee') ON CONFLICT DO NOTHING`,
    [recordId, actorId]
  );
  // Та же строка, что у ручного назначения (logAssigneeChange): её показывают
  // и лента, и «История».
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1,$2,'system',$3,$4::jsonb)`,
    [recordId, actorId, `назначен исполнитель: ${actor.name ?? `Пользователь ${actorId}`} — взял задачу в работу`,
     JSON.stringify({ kind: 'assignee', action: 'added', userId: actorId, role: 'assignee', reason: 'took_in_progress' })]
  );
}
