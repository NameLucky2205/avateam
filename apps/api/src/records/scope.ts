import { pool, currentAccountId, runWithAccount } from '../db.js';
import type { Role } from '../auth/sessions.js';
import { can, rowScopeSql } from '../permissions.js';
import { CLIENT_WAITING_SINCE } from '../helpdesk/waiting.js';
import {
  projectMemberScopeSql,
  projectRecordScopeSql,
  readScopeForRecords,
  type ReadScope,
} from '../dev/project-access.js';
import { customPermissionReadSql, runWithActorPermissions } from '../permission-context.js';

export function withRecordActor<T>(actorId: number | null | undefined, fn: () => Promise<T>): Promise<T> {
  if (actorId == null) return fn();
  const run = () => runWithActorPermissions(actorId, fn);
  // Existing database fixtures use the same account-1 fallback as db.ts.
  if (process.env.NODE_ENV === 'test' && currentAccountId() == null) return runWithAccount(1, run);
  return run();
}

// Контекст видимости: чьи это глаза. Явная приватность проектов ограничивает
// все роли; member дополнительно видит связанные с ним записи.
export interface Viewer {
  userId: number;
  role: Role;
  /**
   * Сотрудник компании. FALSE — внешний пользователь (клиент/контакт с личным
   * кабинетом): ему не отдаются внутренние комментарии (is_hidden).
   *
   * Поле обязательное намеренно: если сделать его необязательным, забытая точка
   * вызова молча получит «неизвестно» и решать придётся значению по умолчанию —
   * а любое умолчание здесь либо прячет переписку от своих, либо показывает её
   * клиенту. Обязательность перекладывает поиск таких точек на компилятор.
   */
  isStaff: boolean;
}

/**
 * Поля Planfix, которые в списке не нужны и составляют основную часть веса.
 *
 * `_planfixDescription` — полный текст описания задачи, в списке он не
 * показывается ни в одной колонке, но уезжает в браузер по каждой записи.
 * На выборке в тысячу договоров это мегабайты трафика ради данных, которые
 * увидят только при открытии карточки.
 */
const LIST_DATA_EXCLUDE = "ARRAY['_planfixDescription','_planfixCommentsDone','_planfixTemplateId','_planfixCustom','_dadata','_partyImport']";

// У действующих пользовательских полей сохраняем исходное значение. В архиве
// закрытия остаётся прежний ввод, но в ответах за результат отвечает этап.
const RECORD_DATA = `CASE WHEN ot.key = 'deal' AND r.data ? 'closed_result'
  AND EXISTS (SELECT 1 FROM fields old_field WHERE old_field.object_type_id = ot.id
               AND old_field.key = 'closed_result' AND old_field.options->>'retired' = 'true')
  THEN r.data - 'closed_result' ELSE r.data END`;

export const RECORD_SELECT = `
  SELECT r.id,
         -- Номер задачи, под которым её знают на доске (перенесён из Weeek).
         -- Полная карточка показывала внутренний id, и одна задача выглядела
         -- как две разные: #4380 на доске и #54294 в карточке.
         r.seq,
         r.object_type_id AS "objectTypeId", ot.key AS "objectTypeKey", ot.name AS "objectTypeName",
         r.title, r.status_id AS "statusId", s.key AS "statusKey", s.name AS "statusName", s.color AS "statusColor",
         r.project_id AS "projectId", r.counterparty_id AS "counterpartyId", r.parent_id AS "parentId",
         cp.title AS "counterpartyName", pr.title AS "projectName", pa.title AS "parentTitle",
         r.team_id AS "teamId", tm.name AS "teamName",
         r.author_id AS "authorId",
         NULLIF(btrim(COALESCE(au.name,'') || ' ' || COALESCE(au.surname,'')), '') AS "authorName",
         au.login AS "authorLogin",
         ${RECORD_DATA} AS data, r.start_at AS "startAt", r.due_at AS "dueAt",
         -- Дедлайн SLA считается по лимиту статуса (statuses.time_limit_minutes),
         -- но наружу не отдавался: в карточке обращения стояло «Уровень SLA —»,
         -- и до срока ответа было не докопаться.
         r.sla_deadline_at AS "slaDeadlineAt", r.status_since AS "statusSince",
         -- С какого момента предупреждать «скоро срок» (helpdesk/sla.ts): сервер
         -- считал его для уведомлений, а список обращений его не получал и не мог
         -- подсветить строку до срока (AVA-61419).
         r.sla_warning_at AS "slaWarningAt",
         -- Ничьё обращение после просрочки (жучок №208): когда сообщили линии,
         -- когда сообщат или уже сообщили руководителям — полоса очереди карточки.
         r.sla_notified_at AS "slaNotifiedAt", r.sla_escalate_at AS "slaEscalateAt",
         r.sla_escalated_at AS "slaEscalatedAt",
         -- Кто и когда взял обращение в работу (очередь, 0128): время реакции
         -- в карточке считается от создания до taken_at.
         r.taken_at AS "takenAt", r.taken_by AS "takenBy",
         -- Клиент обращения — человек (0131); «Контрагент» у обращения — его организация.
         r.contact_id AS "contactId", ct.title AS "contactName",
         -- Клиент ждёт ответа (helpdesk/waiting.ts): только у открытых обращений,
         -- у остальных типов подзапрос не выполняется.
         CASE WHEN ot.key = 'ticket' AND COALESCE(s.active, true) THEN ${CLIENT_WAITING_SINCE} END AS "clientWaitingSince",
         NULLIF(btrim(COALESCE(tk.name,'') || ' ' || COALESCE(tk.surname,'')), '') AS "takenByName",
         r.created_at AS "createdAt", r.updated_at AS "updatedAt",
         r.deleted_at AS "deletedAt",
         -- Пометка «На удаление» (0175): кто и когда попросил удалить запись,
         -- не имея права удаления, — бейдж в карточке и списке.
         r.delete_requested_at AS "deleteRequestedAt", r.delete_requested_by AS "deleteRequestedBy",
         NULLIF(btrim(COALESCE(dr.name,'') || ' ' || COALESCE(dr.surname,'')), '') AS "deleteRequestedByName",
         /*
          * Где задача лежит на доске — первичное размещение.
          *
          * Карточка спрашивала у записи columnId, а запись его не знала:
          * поле «Доска и колонка» всегда показывало «— не на доске —», даже
          * когда задача стояла в колонке, и подставляло первый проект по
          * алфавиту («100 лет»). Жучок №69: «Проставляется Проект, Доска,
          * а колонка нет».
          */
         loc.board_id AS "boardId", loc.column_id AS "columnId"
  FROM records r
  JOIN object_types ot ON ot.id = r.object_type_id
  -- Постановщик обязателен по правилам предметной области, но его имя нигде не
  -- показывалось: в карточке был только исполнитель, и «кто это придумал» —
  -- вопрос, на который система не отвечала.
  LEFT JOIN users au ON au.id = r.author_id
  LEFT JOIN users tk ON tk.id = r.taken_by
  LEFT JOIN users dr ON dr.id = r.delete_requested_by
  LEFT JOIN records ct ON ct.id = r.contact_id AND ct.deleted_at IS NULL
  LEFT JOIN statuses s ON s.id = r.status_id
  LEFT JOIN teams tm ON tm.id = r.team_id
  LEFT JOIN records cp ON cp.id = r.counterparty_id
  LEFT JOIN records pr ON pr.id = r.project_id
  LEFT JOIN records pa ON pa.id = r.parent_id
  /*
   * Первичное размещение — то, которым управляется статус. Задача стоит и на
   * нескольких досках сразу, но «где она» в карточке значит именно главное
   * место; LATERAL с LIMIT 1 держит выдачу по одной строке на запись.
   */
  LEFT JOIN LATERAL (
    SELECT rl.board_id, rl.column_id
      FROM record_locations rl
     WHERE rl.record_id = r.id
     ORDER BY rl.is_primary DESC, rl.board_id
     LIMIT 1
  ) loc ON true
`;

/*
 * Выборка для списков: те же поля, но из data вырезаны тяжёлые остатки импорта.
 * Карточка (getRecord), экспорт и отчёты по-прежнему берут RECORD_SELECT целиком.
 *
 * Про урезание говорим вслух — флагом в ответе. Раньше список и карточка
 * приходили под одним и тем же типом, отличаясь содержимым data: код, читавший
 * поле из списка, молча получал undefined и делал вывод, что поле пустое.
 */
export const LIST_SELECT = RECORD_SELECT.replace(
  `${RECORD_DATA} AS data,`,
  `(${RECORD_DATA} - ${LIST_DATA_EXCLUDE}) AS data, true AS "dataTrimmed",`
);

/** Подписи связей читаются с полными правами; исходные ID сохраняются для правки карточки. */
export function recordSelectForViewer(select: string, viewer: Viewer | undefined, params: unknown[], readScope: ReadScope = {}): string {
  if (!viewer) return select;
  for (const [alias, column] of [['cp', 'counterparty_id'], ['pr', 'project_id'], ['pa', 'parent_id'], ['ct', 'contact_id']] as const) {
    const scope = recordReadScopeSql(viewer, params, readScope);
    // Внутренний r оставляет единый компилятор прав независимым от алиаса связи.
    const readable = `EXISTS (SELECT 1 FROM records r WHERE r.id=${alias}.id AND r.deleted_at IS NULL ${scope})`;
    const join = `LEFT JOIN records ${alias} ON ${alias}.id = r.${column}`;
    select = select.replace(join, `${join} AND ${readable}`);
  }
  return select;
}

/**
 * SQL-условие видимости для member (по индексу плейсхолдера userId).
 * Экспортируется, чтобы funnel/search применяли ту же RBAC-логику, что и listRecords.
 */
export function memberScopeSql(idx: number, projectMembersSql = projectMemberScopeSql(`$${idx}`)): string {
  return `AND (r.team_id IN (SELECT team_id FROM team_members WHERE user_id=$${idx})
              OR r.author_id=$${idx}
              OR EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id=r.id AND ra.user_id=$${idx})
              -- Участник ПРОЕКТА видит его задачи автоматически, даже если сама
              -- задача другой команды/без команды и он не её автор/исполнитель.
              -- Раньше project_id в видимости не участвовал вовсе (дыра RBAC,
              -- docs/plan-vs-singularity.md §1.2) — задачи «терялись» для тех,
              -- кто состоит в проекте, но не в конкретной задаче.
              OR (r.project_id IS NOT NULL AND EXISTS (
                    SELECT 1 FROM records proj
                     WHERE proj.id = r.project_id
                       AND (proj.team_id IN (SELECT team_id FROM team_members WHERE user_id=$${idx})
                            OR proj.author_id=$${idx}
                            OR EXISTS (SELECT 1 FROM record_assignees pa
                                        WHERE pa.record_id = proj.id AND pa.user_id=$${idx}))
                  ))
              OR ${projectMembersSql})`;
}

/**
 * Единая видимость чтения: запрет типа и row_scope проверяются для КАЖДОЙ
 * записи, в том числе при поиске без типа. Иначе карточка/глобальный поиск
 * раскрывали то, что список уже скрывал (#60308, #60309).
 * memberScopeSql остаётся условием отношения к записи. Личные коллекции задач
 * дополнительно используют taskViewScopeSql, независимо от прав чтения.
 * Алиас records — r; возвращается фрагмент AND, параметры дополняются на месте.
 *
 * opts.hiddenIds — записи закрытых проектов, заранее посчитанные
 * hiddenProjectRecordIds для этого же зрителя: тогда вместо рекурсивного
 * обхода в запросе — сравнение со списком (пустой список — условия нет).
 * Отбор тот же: x NOT IN (обход) ≡ NOT (x = ANY(список)), NULL в списке не бывает.
 * opts.memberProjectIds — так же для допущенных проектов участника
 * (memberProjectRecordIds): x IN (обход) ≡ x = ANY(список). Оба списка
 * собирает readScopeOf — один раз на запрос.
 */
export function recordReadScopeSql(viewer: Viewer, params: unknown[], opts: ReadScope = {}): string {
  const customScope = customPermissionReadSql(viewer, params).trim();
  // Как can(): у администратора действует can_view базовой матрицы, у владельца — полный доступ.
  // Базовый row_scope остаётся ограничением member; дополнительный — для любой назначенной роли.
  const adminScope = viewer.role === 'admin' ? `AND NOT EXISTS (
    SELECT 1 FROM object_permissions read_perm WHERE read_perm.object_type_id=r.object_type_id
      AND read_perm.role='admin' AND NOT read_perm.can_view
  )` : '';
  // Общая карточка и поиск не должны раскрывать внутренние цели внешним контактам.
  const staffScope = viewer.isStaff ? '' : `AND NOT EXISTS (
    SELECT 1 FROM object_types internal_type WHERE internal_type.id=r.object_type_id AND internal_type.key='goal'
  )`;
  const withCustomScope = (scope: string): string => [scope, adminScope, customScope, staffScope].filter(Boolean).join(' ');
  const hidden = opts.hiddenIds;
  const hiddenSql = (): string => (hidden?.length ? `AND NOT (r.id = ANY($${params.push([...hidden])}::bigint[]))` : '');
  /*
   * Готовый список скрытых записей и не участник: номер смотрящего в SQL не
   * нужен — и в параметры не кладётся. Лишний параметр, на который запрос не
   * ссылается, Postgres отвергает («bind message supplies 3 parameters, but
   * prepared statement requires 2») — так падал входной экран документооборота
   * у владельца (CI 19.10.2026).
   */
  if (hidden != null && viewer.role !== 'member') return withCustomScope(hiddenSql());
  params.push(viewer.userId);
  const idx = params.length;
  const privacy = hidden == null ? `AND ${projectRecordScopeSql(`$${idx}`)}` : hiddenSql();
  if (viewer.role !== 'member') return withCustomScope(privacy);
  // Без закрытых проектов privacy пуст, и фрагмент обязан начинаться с «AND»:
  // вызывающие срезают его так — .replace(/^AND\s+/, '') (buildSearchWhere).
  return withCustomScope(`${privacy ? `${privacy} ` : ''}AND EXISTS (
    SELECT 1 FROM object_types read_type
    LEFT JOIN object_permissions read_perm
      ON read_perm.object_type_id = read_type.id AND read_perm.role = 'member'
    WHERE read_type.id = r.object_type_id
      AND COALESCE(read_perm.can_view, true)
      AND CASE COALESCE(read_perm.row_scope, 'all')
        WHEN 'own' THEN ${rowScopeSql('own', viewer, idx)}
        WHEN 'team' THEN ${rowScopeSql('team', viewer, idx)}
        ELSE ${memberScopeSql(idx, memberProjectsSql(opts.memberProjectIds, params)).replace(/^AND\s+/, '')}
      END
  )`);
}

/** Допущенные проекты участника готовым списком; без списка — обход по умолчанию. */
function memberProjectsSql(ids: readonly number[] | undefined, params: unknown[]): string | undefined {
  if (!ids) return undefined;
  return ids.length ? `r.id = ANY($${params.push([...ids])}::bigint[])` : 'FALSE';
}

/** Точечное чтение и восстановление используют те же права, что и список. */
export async function canView(row: { id: number }, viewer: Viewer, readScope?: ReadScope): Promise<boolean> {
  const params: unknown[] = [row.id];
  // Проверяется одна запись — и видимость считаем только для неё: обход вверх
  // от неё, а не разворот всех допущенных проектов (readScopeForRecords).
  const scope = recordReadScopeSql(viewer, params, readScope ?? await readScopeForRecords(viewer, [row.id]));
  return (await pool.query(
    `SELECT 1 FROM records r WHERE r.id=$1 ${scope}`, params
  )).rows.length > 0;
}

/** Видит ли viewer запись (та же RBAC-видимость, что GET /api/records/:id). */
export async function recordVisibleTo(recordId: number, viewer: Viewer): Promise<boolean> {
  return withRecordActor(viewer.userId, () => recordVisibleToInPermissionContext(recordId, viewer));
}

/*
 * Те же три условия, на которых getRecord возвращает null: записи нет или она в
 * Корзине; member без can_view на тип; canView (единые права чтения). Всё
 * остальное в getRecord — подписи связей, исполнители, доски, лента — на ответ
 * «видна или нет» не влияет.
 *
 * Раньше здесь был полный getRecord: пять копий условия видимости (четыре в
 * подписях связей + canView), у участника каждая — рекурсивный обход проектов.
 * Проверку зовут /changes, /git, /tokens, /links, /commits и PATCH, и открытие
 * карточки у участника стоило ~310 мс на каждый такой запрос против ~65 мс у
 * администратора (журнал прода 31.10–07.11.2026).
 */
async function recordVisibleToInPermissionContext(recordId: number, viewer: Viewer): Promise<boolean> {
  const row = (await pool.query<{ id: number; objectTypeId: number }>(
    `SELECT r.id, r.object_type_id AS "objectTypeId" FROM records r WHERE r.id=$1 AND r.deleted_at IS NULL`,
    [recordId],
  )).rows[0];
  if (!row) return false;
  if (viewer.role === 'member' && !(await can(row.objectTypeId, 'member', 'view'))) return false;
  return canView(row, viewer);
}
