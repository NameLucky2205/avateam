interface DeadlineInput {
  parentId?: number | null;
  dueAt?: string | null;
}

interface StoredTask {
  id: number;
  parentId: number | null;
  dueAt: Date | string | null;
}

interface DeadlineDb {
  query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/**
 * Вызывать после проверки прав в транзакции записи. При правке текущая строка
 * уже заблокирована, при создании её ещё нет. Сроки без времени уже приведены
 * к концу дня в поясе пользователя.
 */
export async function assertTaskDeadlines(
  db: DeadlineDb, accountId: number, input: DeadlineInput, old?: StoredTask,
): Promise<void> {
  const dueAt = input.dueAt === undefined ? old?.dueAt : input.dueAt;
  if (!dueAt) return;
  const parentId = input.parentId === undefined ? old?.parentId : input.parentId;
  const changedDue = input.dueAt !== undefined &&
    (old?.dueAt == null || new Date(dueAt).getTime() !== new Date(old.dueAt).getTime());
  if (!changedDue && parentId === old?.parentId) return;

  if (parentId != null) {
    // Блокируем даже родителя без срока. Пока добавляем подзадачу, он не
    // получит более ранний срок. NOWAIT исключает встречное ожидание строк.
    try {
      const parent = (await db.query(
        `SELECT r.due_at < $3::timestamptz AS late
           FROM records r JOIN object_types ot ON ot.id = r.object_type_id
          WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'task' AND r.deleted_at IS NULL
          FOR SHARE OF r NOWAIT`,
        [parentId, accountId, dueAt],
      )).rows[0];
      if (parent?.late) {
        throw Object.assign(new Error('Срок подзадачи не может быть позже срока родительской задачи'), {
          status: 400, code: 'subtask_due_after_parent',
        });
      }
    } catch (error) {
      if ((error as { code?: string })?.code !== '55P03') throw error;
      throw Object.assign(new Error('Родительскую задачу сейчас меняют. Повторите сохранение'), { status: 409 });
    }
  }

  if (old && changedDue) {
    const later = await db.query(
      `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.parent_id = $1 AND r.account_id = $2 AND ot.key = 'task' AND r.deleted_at IS NULL
          AND s.active IS DISTINCT FROM false AND r.due_at > $3::timestamptz
        LIMIT 1`,
      [old.id, accountId, dueAt],
    );
    if (later.rows.length) {
      throw Object.assign(new Error('Срок задачи не может быть раньше срока незавершённой подзадачи'), {
        status: 400, code: 'parent_due_before_subtask',
      });
    }
  }
}
