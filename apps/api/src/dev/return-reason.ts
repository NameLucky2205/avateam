// Правило обязательной причины возврата задачи с проверки или из закрытых (GitLab #404).
//
// Единственный источник правды: вызывается из records/status.ts (setStatusInTransaction),
// через который проходят карточка, доска, список/пакет и MCP.
// Правило: вернуть чужую задачу (где есть исполнители и инициатор не среди них)
// с проверки (review → более ранний активный статус) или из закрытых (active=false → active!=false)
// без причины нельзя (400 return_reason_required). Сам исполнитель может указать причину опционально.
import {
  formatReturnReason,
  isTaskReturnReason,
  MAX_RETURN_NOTE_LEN,
  RETURN_REASON_REQUIRED_CODE,
  returnReasonRequiresNote,
  TASK_RETURN_REASON_KEYS,
  taskReturnReasonLabel,
  type TaskReturnReason,
  t,
} from '@avateam/shared';
import type { Db } from '../db.js';

export interface StatusEdge {
  key: string | null;
  active: boolean | null;
  position: number | null;
}

export interface ResolvedReturnReason {
  reason: TaskReturnReason;
  note: string | null;
  label: string;
  formatted: string;
}

/**
 * Является ли переход возвратом задачи с проверки или из закрытых обратно в работу.
 * Совпадает с RETURN_TRANSITION_SQL и предикатом в my-work.ts / overview.ts.
 */
export function isTaskReturnTransition(
  typeKey: string | null | undefined,
  from: StatusEdge,
  to: StatusEdge,
): boolean {
  if (typeKey !== 'task') return false;
  if (to.active === false) return false;
  if (from.active === false) return true;
  return from.key === 'review'
    && typeof from.position === 'number'
    && typeof to.position === 'number'
    && to.position < from.position;
}

/** Провалидировать пару (reason, note) для возврата задачи. */
export function validateReturnReason(rawReason: unknown, rawNote?: unknown): ResolvedReturnReason {
  if (!isTaskReturnReason(rawReason)) {
    throw Object.assign(
      new Error(t('Укажите причину возврата из списка: {v0}', { v0: TASK_RETURN_REASON_KEYS.join(', ') })),
      { status: 400, code: RETURN_REASON_REQUIRED_CODE, allowed: [...TASK_RETURN_REASON_KEYS] },
    );
  }
  const noteStr = rawNote == null ? '' : typeof rawNote === 'string' ? rawNote.trim() : null;
  if (noteStr === null) {
    throw Object.assign(new Error('Пояснение к возврату должно быть строкой'), { status: 400, code: 'invalid_return_note' });
  }
  if (noteStr.length > MAX_RETURN_NOTE_LEN) {
    throw Object.assign(
      new Error(t('Пояснение к возврату длиннее {v0} символов', { v0: MAX_RETURN_NOTE_LEN })),
      { status: 400, code: 'invalid_return_note' },
    );
  }
  if (returnReasonRequiresNote(rawReason) && !noteStr) {
    throw Object.assign(
      new Error('Для причины «Другое» обязательно укажите пояснение'),
      { status: 400, code: 'return_note_required' },
    );
  }
  const note = noteStr || null;
  return {
    reason: rawReason,
    note,
    label: taskReturnReasonLabel(rawReason),
    formatted: formatReturnReason(rawReason, note),
  };
}

export interface EnforceReturnReasonInput {
  recordId: number;
  typeKey: string | null | undefined;
  from: StatusEdge;
  to: StatusEdge;
  actorId: number | null;
  system?: boolean;
  returnReason?: unknown;
  returnNote?: unknown;
}

/**
 * Проверить правило причины возврата внутри транзакции смены статуса.
 * Возвращает isReturn (для адресного уведомления #431) и нормализованную причину (если передана).
 */
export async function enforceReturnReason(
  db: Db,
  input: EnforceReturnReasonInput,
): Promise<{ isReturn: boolean; resolved: ResolvedReturnReason | null }> {
  const isReturn = isTaskReturnTransition(input.typeKey, input.from, input.to);
  if (!isReturn) return { isReturn: false, resolved: null };

  if (input.returnReason !== undefined && input.returnReason !== null && input.returnReason !== '') {
    return { isReturn: true, resolved: validateReturnReason(input.returnReason, input.returnNote) };
  }

  // Системные пути (автоматизация/миграция) не требуют интерактивной причины.
  if (input.system || input.actorId == null) {
    return { isReturn: true, resolved: null };
  }

  const { rows } = await db.query<{ userId: number | string }>(
    `SELECT user_id AS "userId" FROM record_assignees WHERE record_id = $1 AND role = 'assignee'`,
    [input.recordId],
  );
  const assignees = rows.map((r) => Number(r.userId));
  // Чужая задача: есть хотя бы один исполнитель, и инициатор возврата не среди них.
  const isReturningOthersTask = assignees.length > 0 && !assignees.includes(input.actorId);
  if (isReturningOthersTask) {
    throw Object.assign(
      new Error('При возврате чужой задачи с проверки или из закрытых укажите причину'),
      { status: 400, code: RETURN_REASON_REQUIRED_CODE, allowed: [...TASK_RETURN_REASON_KEYS] },
    );
  }
  return { isReturn: true, resolved: null };
}

/** Разобрать сохранённую причину возврата из payload / data. */
export function parseStoredReturnReason(
  rawReason: unknown,
  rawNote?: unknown,
): { key: TaskReturnReason; label: string; note: string | null } | null {
  if (!isTaskReturnReason(rawReason)) return null;
  const note = typeof rawNote === 'string' && rawNote.trim() ? rawNote.trim() : null;
  return { key: rawReason, label: taskReturnReasonLabel(rawReason), note };
}
