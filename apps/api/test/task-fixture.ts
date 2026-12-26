// Фикстура для тестов, создающих задачи.
//
// С коммита «обязательные правила задач» createRecord отвергает задачу без
// постановщика, исполнителя и срока (assertTaskRules), а updateRecord требует
// актора (assertCanEditTask). Тесты, написанные до этого правила, передавали
// actorId=null и assigneeIds=[] — и разом покраснели.
//
// Держим подстановку в одном месте: правило может ужесточиться ещё раз, и тогда
// чинить придётся один файл, а не каждый набор тестов.

import { pool } from '../src/db.js';
import { createRecord } from '../src/records.js';

/** Срок для тестовых задач: фиксированный и заведомо будущий. */
export const TEST_DUE_AT = '2030-01-01T12:00:00.000Z';

let cached: number | null = null;

/**
 * Постановщик и исполнитель тестовых задач — владелец аккаунта из сида.
 * Ищем по роли, а не по id=1: сид волен поменять нумерацию, а требование
 * «у задачи есть постановщик» останется.
 */
export async function testActorId(): Promise<number> {
  if (cached != null) return cached;
  const row = (
    await pool.query<{ id: number }>(
      "SELECT id FROM users WHERE role = 'owner' ORDER BY id LIMIT 1"
    )
  ).rows[0];
  if (!row) {
    throw new Error('в БД нет пользователя с ролью owner — выполните pnpm db:seed');
  }
  cached = Number(row.id);
  return cached;
}

/**
 * Создаёт задачу, удовлетворяющую обязательным правилам. Возвращает то же, что
 * createRecord, — вызывающая сторона приводит результат к своей форме строки.
 */
export async function createTestTask(
  title: string,
  data: Record<string, unknown> = {}
): Promise<unknown> {
  const actorId = await testActorId();
  return createRecord(
    {
      objectTypeKey: 'task',
      title,
      data,
      assigneeIds: [actorId],
      dueAt: TEST_DUE_AT,
    },
    actorId
  );
}
