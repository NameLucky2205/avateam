/*
 * Роли людей на записи: исполнитель, участник, наблюдатель.
 *
 * Роль «наблюдатель» (record_assignees.role = 'auditor') была в схеме с
 * первой миграции и закрыта сервером на «только чтение» (isRecordAuditor), но
 * поставить её было негде: QA искал поле «Наблюдатели» и писал имена в
 * пользовательское поле «Пользователи» (жучок №113, предложение №182). Теперь
 * карточка даёт добавить наблюдателя, лента и уведомление называют его
 * наблюдателем, а не исполнителем.
 *
 * Чистые функции без базы — проверяются тестами (__tests__/record-roles.test.ts).
 */

export type AssigneeRole = 'assignee' | 'participant' | 'auditor';

interface RoleWords {
  added: string;
  removed: string;
  notice: string;
}

const WORDS: Readonly<Record<AssigneeRole, RoleWords>> = {
  assignee: { added: 'назначен исполнитель', removed: 'снят исполнитель', notice: 'Вас назначили исполнителем' },
  participant: { added: 'добавлен участник', removed: 'снят участник', notice: 'Вас добавили участником' },
  auditor: { added: 'добавлен наблюдатель', removed: 'снят наблюдатель', notice: 'Вас добавили наблюдателем' },
};

function wordsOf(role: string): RoleWords {
  return WORDS[(role in WORDS ? role : 'assignee') as AssigneeRole];
}

/** Строка ленты и «Истории» о смене состава: «добавлен наблюдатель: Иван». */
export function assigneeChangeText(role: string, action: 'added' | 'removed', name: string): string {
  const w = wordsOf(role);
  return `${action === 'added' ? w.added : w.removed}: ${name}`;
}

/** Текст уведомления тому, кого добавили. */
export function assignedNotice(role: string, title: string): string {
  return `${wordsOf(role).notice}: «${title}»`;
}

export type RoleAssignmentPlan =
  | { ok: true; dropAuditor: boolean }
  | { ok: false; status: number; error: string };

/**
 * Можно ли дать человеку роль на записи и что при этом поправить.
 *
 * Наблюдатель на записи только читает — это сильнее роли в аккаунте
 * (server.ts, app.use('/api/records/:id')). Отсюда два запрета:
 * - себя наблюдателем не ставим: сразу после этого снять отметку уже нельзя —
 *   любое изменение записи, включая состав, наблюдателю запрещено;
 * - исполнителя или участника наблюдателем не делаем — он молча потерял бы
 *   право менять собственную задачу.
 * И обратное: наблюдателя назначили исполнителем — отметку наблюдателя
 * снимаем, иначе исполнитель не смог бы даже сменить статус.
 */
export function planRoleAssignment(input: {
  role: AssigneeRole; userId: number; actorId: number | null; currentRoles: readonly string[];
}): RoleAssignmentPlan {
  const { role, userId, actorId, currentRoles } = input;
  if (role === 'auditor') {
    if (actorId != null && actorId === userId) {
      return {
        ok: false, status: 400,
        error: 'Себя наблюдателем не добавить: наблюдатель только читает запись, и снять отметку вы бы уже не смогли',
      };
    }
    if (currentRoles.some((r) => r === 'assignee' || r === 'participant')) {
      return {
        ok: false, status: 409,
        error: 'Этот человек уже исполнитель или участник записи — наблюдателем его не сделать, он потерял бы право её менять',
      };
    }
    return { ok: true, dropAuditor: false };
  }
  return { ok: true, dropAuditor: currentRoles.includes('auditor') };
}
