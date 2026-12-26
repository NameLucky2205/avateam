import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import type { Role } from '../auth/sessions.js';
import { actingRole } from '../auth/acting-role.js';
import { permissionRoleAllows } from '../permission-context.js';
import {
  changeVerdict,
  recordRights,
  type RecordActor,
  type RecordRights,
  type Verdict,
} from '../record-rights.js';
import { recordVisibleTo, withRecordActor, type Viewer } from './scope.js';

/**
 * Роль пользователя аккаунта по id (для field-level проверок записи, когда в
 * records.ts передаётся только actorId). Неизвестный/системный actor (null) →
 * 'owner' (полный доступ, не ограничивается). Внешний слой (server.ts) уже
 * проверяет object-level can('create'/'edit') до вызова — здесь только поля.
 */
export async function roleOfActor(actorId: number | null): Promise<Role> {
  if (actorId == null) return 'owner';
  const row = (await pool.query('SELECT role FROM users WHERE id=$1', [actorId])).rows[0] as
    { role: Role } | undefined;
  return actingRole(actorId, row?.role ?? 'member');
}

/** Model callers must not detach a hidden task/project through an unguarded patch. */
export async function viewerOfActor(actorId: number | null, acc: number): Promise<Viewer | undefined> {
  if (actorId == null) return undefined; // Internal jobs have no authenticated viewer.
  const user = (await pool.query<{ role: Role; isStaff: boolean }>(
    'SELECT role, is_staff AS "isStaff" FROM users WHERE id=$1 AND account_id=$2', [actorId, acc]
  )).rows[0];
  if (!user) throw Object.assign(new Error('Нужен вход в систему'), { status: 401 });
  return { userId: actorId, role: actingRole(actorId, user.role), isStaff: user.isStaff };
}

/**
 * Задача раздела «Разработка»: помечается при создании на доске и остаётся
 * помеченной навсегда. Метка в data, а не отдельная колонка: она про
 * происхождение записи, а не про её состояние, и таких признаков там уже
 * несколько (_weeekId, _backlogId).
 */
export function isDevTask(data: unknown): boolean {
  return !!(data && typeof data === 'object' && (data as Record<string, unknown>)._dev === true);
}

/**
 * Задача «Разработки» без исполнителя достаётся автору.
 *
 * Было (жучок №218, QA 19.10.2026): «+ Задача» в колонке доски с пустым полем
 * «— исполнитель —» создавала задачу без исполнителя — «Исполнители: не
 * назначены», и в «Моих задачах» её не видел никто. Стало: правило владельца
 * «исполнитель обязателен, по умолчанию — автор» — и на сервере, а не только
 * в форме: так же создают подзадачу из карточки и любой клиент API.
 * Переданный список не трогаем; задачи вне «Разработки» по-прежнему требуют
 * исполнителя явно (assertTaskRules).
 */
export function withDefaultDevAssignee<T extends { objectTypeKey: string; data?: unknown; assigneeIds?: readonly number[] }>(
  input: T, actorId: number | null,
): T {
  if (actorId == null || input.objectTypeKey !== 'task' || !isDevTask(input.data)) return input;
  if (input.assigneeIds && input.assigneeIds.length > 0) return input;
  return { ...input, assigneeIds: [actorId] };
}

/** Запись и отношение к ней человека — то, по чему решают правила record-rights.ts. */
export interface RecordActorFacts {
  typeKey: string;
  objectTypeId: number;
  /** Задача «Разработки»: исполнитель и срок ей не обязательны. */
  isDev: boolean;
  actor: RecordActor;
}

/**
 * Один запрос: тип записи, постановщик и все роли человека на ней. null —
 * записи нет. Роль в аккаунте внутреннего вызова (actorId=null) — owner, как
 * в roleOfActor.
 */
export async function recordActorFacts(recordId: number, actorId: number | null): Promise<RecordActorFacts | null> {
  const row = (await pool.query(
    `SELECT ot.key AS "typeKey", ot.id AS "objectTypeId", r.data, r.author_id AS "authorId",
            COALESCE((SELECT array_agg(ra.role::text) FROM record_assignees ra
                       WHERE ra.record_id = r.id AND ra.user_id = $2), '{}') AS roles,
            (SELECT u.role FROM users u WHERE u.id = $2) AS "accountRole"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1`,
    [recordId, actorId]
  )).rows[0] as {
    typeKey: string; objectTypeId: number; data: unknown; authorId: number | null;
    roles: string[] | null; accountRole: string | null;
  } | undefined;
  if (!row) return null;
  return {
    typeKey: row.typeKey,
    objectTypeId: Number(row.objectTypeId),
    isDev: isDevTask(row.data),
    actor: {
      accountRole: actorId == null ? 'owner' : actingRole(actorId, (row.accountRole ?? 'member') as Role),
      actorId,
      isAuthor: actorId != null && row.authorId != null && Number(row.authorId) === actorId,
      recordRoles: row.roles ?? [],
    },
  };
}

export function throwUnless(verdict: Verdict): void {
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
}

/** Права человека на запись для карточки (record-rights.ts); null — записи нет. */
export async function rightsOfViewer(recordId: number, viewer: Viewer): Promise<RecordRights | null> {
  const facts = await recordActorFacts(recordId, viewer.userId);
  if (!facts) return null;
  const [canEditType, canDeleteType] = await Promise.all([
    can(facts.objectTypeId, viewer.role, 'edit'), can(facts.objectTypeId, viewer.role, 'delete'),
  ]);
  const rights = recordRights({ ...facts.actor, accountRole: viewer.role }, {
    isTask: facts.typeKey === 'task', canEditType, canDeleteType,
  });
  if (facts.typeKey === 'goal') {
    // Заголовок и остальные поля меняются только в форме с версией.
    rights.edit = rights.changeStatus = rights.requestDelete = false;
    rights.delete &&= facts.actor.isAuthor;
    rights.addChild &&= facts.actor.isAuthor;
    rights.addMembers &&= facts.actor.isAuthor;
    rights.removeOthers &&= facts.actor.isAuthor;
    rights.readOnlyReason = 'Цель может изменить её владелец в разделе «Роадмап»';
  }
  return { ...rights, comment: rights.comment && permissionRoleAllows(facts.objectTypeId, 'edit') };
}

/**
 * Кто вправе менять задачу: администратор (owner/admin), её постановщик и её
 * исполнитель (или участник). Наблюдатель — только читает, даже если он
 * администратор (жучок №230: право давала любая строка record_assignees,
 * включая наблюдателя). Правила — record-rights.ts.
 */
export async function assertCanEditTask(recordId: number, actorId: number | null): Promise<void> {
  const facts = await recordActorFacts(recordId, actorId);
  if (!facts) return;
  throwUnless(changeVerdict(facts.actor, true));
}

/**
 * То же правило для путей, которые меняют запись мимо updateRecord: смена
 * статуса, перенос и снятие карточки на доске, оценка, состав, инструменты MCP.
 * Было (аудит 16.10.2026): участник, не постановщик и не исполнитель, двигал
 * чужую задачу в «Готово» на доске — проверялась только видимость. Было
 * (жучок №230, 19.10.2026): наблюдатель двигал её же — строка наблюдателя
 * считалась правом. Наблюдатель получает отказ на записи любого типа; прочие
 * правила — только у задач (у сделок и договоров права по типу).
 */
export async function assertMayChangeTask(
  recordId: number, actorId: number | null, options: { requireExisting?: boolean } = {},
): Promise<void> {
  return withRecordActor(actorId, async () => {
    const facts = await recordActorFacts(recordId, actorId);
    if (!facts && options.requireExisting) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
    if (!facts) return;
    if (actorId != null) {
      const viewer = await viewerOfActor(actorId, await accountId());
      if (!viewer || !(await recordVisibleTo(recordId, viewer))) throw Object.assign(new Error('Запись не найдена'), { status: 404 });
      if (!(await can(facts.objectTypeId, viewer.role, 'edit'))) throw Object.assign(new Error('Редактирование записей этого типа запрещено'), { status: 403 });
    }
    // Автор цели всегда её владелец, смена постановщика через запись запрещена.
    if (facts.typeKey === 'goal' && !facts.actor.isAuthor) {
      throw Object.assign(new Error('Цель может изменить только её владелец'), { status: 403 });
    }
    throwUnless(changeVerdict(facts.actor, facts.typeKey === 'task'));
  });
}

/**
 * Кто вправе передать задачу другому постановщику: администратор и сам
 * постановщик. Исполнителю это не даётся намеренно: право менять задачу он
 * получил, чтобы вести работу, а не чтобы переписывать, с кого она началась.
 */
export async function assertCanChangeAuthor(
  currentAuthorId: number | null, actorId: number | null
): Promise<void> {
  const role = await roleOfActor(actorId);
  if (role === 'owner' || role === 'admin') return;
  if (!actorId) throw Object.assign(new Error('Нужен вход в систему'), { status: 401 });
  if (currentAuthorId != null && currentAuthorId === actorId) return;
  throw Object.assign(
    new Error('Сменить постановщика может он сам или администратор'),
    { status: 403 }
  );
}
