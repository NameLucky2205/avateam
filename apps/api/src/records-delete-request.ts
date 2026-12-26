import { tx } from './db.js';
import { can } from './permissions.js';
import { assertMayChangeTask, getRecord, isRecordAuditor, type Viewer } from './records.js';

/**
 * Пометка «На удаление» (миграция 0175).
 *
 * Решение владельца 18.10.2026 (жучки №163, №172), слово в слово: «Правильно:
 * можно поставить на удаление, удалить нельзя». Право удаления типа (can_delete)
 * не расширяется: у кого его нет, тот вместо «Удалить» ставит пометку — кто и
 * когда попросил видно в карточке и списке, тот, у кого право есть, находит
 * такие записи фильтром «На удаление» и удаляет их обычным путём в Корзину.
 *
 * Поставить и снять пометку может тот, кто вправе править запись: правка типа,
 * не наблюдатель на записи, у задачи — администратор, автор или исполнитель.
 * Тот же круг лиц, что правит саму запись, — новой ролевой модели нет.
 */

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

/** Текст в ленте записи: кто поставил или снял пометку. */
export const DELETE_REQUEST_TEXT = { set: 'поставил запись на удаление', cleared: 'снял пометку «На удаление»' } as const;

async function assertMayMark(id: number, viewer: Viewer): Promise<void> {
  const record = await getRecord(id, viewer);
  if (!record) throw fail(404, 'Запись не найдена');
  if (await isRecordAuditor(id, viewer.userId)) throw fail(403, 'Роль «наблюдатель» на записи — доступно только чтение');
  if (!(await can(record.objectTypeKey as string, viewer.role, 'edit'))) {
    throw fail(403, 'Недостаточно прав: редактирование записей этого типа запрещено');
  }
  await assertMayChangeTask(id, viewer.userId);
}

/**
 * Поставить запись «На удаление». Повтор ничего не меняет: первая просьба —
 * та, что важна, и второй строки в ленте не появляется.
 */
export async function requestRecordDeletion(id: number, viewer: Viewer): Promise<{ requested: boolean }> {
  await assertMayMark(id, viewer);
  const requested = await tx(async (c) => {
    const res = await c.query(
      `UPDATE records SET delete_requested_at = now(), delete_requested_by = $2
        WHERE id = $1 AND deleted_at IS NULL AND delete_requested_at IS NULL`, [id, viewer.userId]);
    if (!res.rowCount) return false;
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', $3, $4::jsonb)`,
      [id, viewer.userId, DELETE_REQUEST_TEXT.set, JSON.stringify({ kind: 'delete_request', action: 'set' })]);
    return true;
  });
  return { requested };
}

/** Снять пометку «На удаление»: передумали или запись нужна. */
export async function cancelRecordDeletionRequest(id: number, viewer: Viewer): Promise<{ cleared: boolean }> {
  await assertMayMark(id, viewer);
  const cleared = await tx(async (c) => {
    const res = await c.query(
      `UPDATE records SET delete_requested_at = NULL, delete_requested_by = NULL
        WHERE id = $1 AND deleted_at IS NULL AND delete_requested_at IS NOT NULL`, [id]);
    if (!res.rowCount) return false;
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', $3, $4::jsonb)`,
      [id, viewer.userId, DELETE_REQUEST_TEXT.cleared, JSON.stringify({ kind: 'delete_request', action: 'cleared' })]);
    return true;
  });
  return { cleared };
}
