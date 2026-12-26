// Общие проверки прав и ошибок для сервиса «Входящие разработки» (#354, #157).

import { can } from '../permissions.js';
import {
  assertMayChangeTask,
  getRecord,
  isRecordAuditor,
  type Viewer,
} from '../records.js';

export const MAX_INTAKE_REASON_LEN = 4000;

export function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

/** Проверить права на разбор (чтение + edit по типу + не наблюдатель + права задачи). */
export async function assertCanTriageRecord(recordId: number, viewer: Viewer) {
  const record = await getRecord(recordId, viewer);
  if (!record) throw httpError(404, 'Запись не найдена');
  if (!(await can(record.objectTypeKey, viewer.role, 'edit'))) {
    throw httpError(403, 'Недостаточно прав: редактирование записей этого типа запрещено');
  }
  if (await isRecordAuditor(recordId, viewer.userId)) {
    throw httpError(403, 'Роль «наблюдатель» на этой записи — доступно только чтение');
  }
  await assertMayChangeTask(recordId, viewer.userId);
  return record;
}
