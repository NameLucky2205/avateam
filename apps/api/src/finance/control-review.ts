import { z } from 'zod';
import { currentAccountId, pool } from '../db.js';
import { recordReadScopeSql, withRecordActor, type Viewer } from '../records/scope.js';

export const financeMonth = z.string().regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/, 'месяц — ГГГГ-ММ, год 2000–2100');
export const reviewSchema = z.object({
  month: financeMonth, id: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(['open', 'in_progress', 'done']),
  comment: z.string().trim().max(1000).refine(s => !s.includes('\0')),
  version: z.string().regex(/^[1-9]\d{0,18}$/).nullable(),
  taskId: z.number().int().positive().safe().nullish(),
}).strict();
type Input = z.infer<typeof reviewSchema>;
type ReviewRow = Pick<Input, 'id' | 'status' | 'comment'> & { version: string; updatedAt: Date; taskId: string | null };

const columns = `finding_id AS id, status, comment_text AS comment, version::text, updated_at AS "updatedAt", task_id::text AS "taskId"`;
const liveTaskExistsSql = `EXISTS (
  SELECT 1 FROM records t
    JOIN object_types ot ON ot.id = t.object_type_id
   WHERE t.id = fin_control_reviews.task_id
     AND t.account_id = fin_control_reviews.account_id
     AND ot.key = 'task'
     AND t.deleted_at IS NULL
)`;

function requireAccount(): number {
  const account = currentAccountId();
  if (!account) throw Object.assign(new Error('Нет контекста аккаунта'), { status: 401 });
  return account;
}

// Доступ к финансам не открывает чужие проекты и задачи. Сами проверки
// остаются видны, но номер и переход в карточку доступны только её участникам
// и другим пользователям с правом чтения этой задачи.
async function visibleTaskIds(ids: number[], viewer: Viewer) {
  if (!ids.length) return new Set<number>();
  return withRecordActor(viewer.userId, async () => {
    const params: unknown[] = [requireAccount(), ids];
    const filter = recordReadScopeSql(viewer, params);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT r.id FROM records r JOIN object_types t ON t.id=r.object_type_id
       WHERE r.account_id=$1 AND r.id=ANY($2::bigint[]) AND t.key='task' AND r.deleted_at IS NULL ${filter}`, params,
    );
    return new Set(rows.map(r => Number(r.id)));
  });
}

function toReview(r: ReviewRow, visible: Set<number>) {
  return {
    status: r.status, comment: r.comment, version: r.version, updatedAt: r.updatedAt.toISOString(),
    hasTask: r.taskId !== null, taskId: r.taskId && visible.has(Number(r.taskId)) ? Number(r.taskId) : null,
  };
}

export async function controlReviews(month: string, ids: string[], viewer: Viewer) {
  if (!ids.length) return {};
  // Мягко удалённая задача (в корзине, deleted_at IS NOT NULL) больше не
  // считается привязанной к проверке, чтобы можно было привязать новую (#576).
  const { rows } = await pool.query<ReviewRow>(
    `SELECT r.finding_id AS id, r.status, r.comment_text AS comment, r.version::text,
            r.updated_at AS "updatedAt", live_task.id::text AS "taskId"
       FROM fin_control_reviews r
       LEFT JOIN (
         SELECT t.id, t.account_id
           FROM records t
           JOIN object_types ot ON ot.id = t.object_type_id
          WHERE ot.key = 'task' AND t.deleted_at IS NULL
       ) live_task ON live_task.id = r.task_id AND live_task.account_id = r.account_id
      WHERE r.account_id=$1 AND r.period_month=$2 AND r.finding_id=ANY($3::text[])`,
    [requireAccount(), month, ids],
  );
  const visible = await visibleTaskIds(rows.flatMap(r => r.taskId ? [Number(r.taskId)] : []), viewer);
  return Object.fromEntries(rows.map(row => [row.id, toReview(row, visible)]));
}

export async function saveReview(input: Input, viewer: Viewer) {
  const account = requireAccount();
  const taskId = input.taskId ?? null;
  if (taskId && !(await visibleTaskIds([taskId], viewer)).has(taskId)) {
    throw Object.assign(new Error('Задача не найдена или нет доступа к ней.'), { status: 404 });
  }
  const params = [account, input.month, input.id, input.status, input.comment, viewer.userId, taskId];
  // Пустая ссылка сохраняет связь с живой задачей, в том числе когда сама
  // карточка скрыта от проверяющего. Если прежняя задача мягко удалена в корзину,
  // разрешаем привязать новую (или очищаем ссылку) без ложного 409 (#576).
  const result = input.version === null
    ? await pool.query<ReviewRow>(
      `INSERT INTO fin_control_reviews (account_id,period_month,finding_id,status,comment_text,updated_by,task_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING ${columns}`, params)
    : await pool.query<ReviewRow>(
      `UPDATE fin_control_reviews
          SET status=$4, comment_text=$5, updated_by=$6, updated_at=clock_timestamp(),
              task_id=CASE WHEN task_id IS NOT NULL AND ${liveTaskExistsSql} THEN task_id ELSE $7 END,
              version=version+1
        WHERE account_id=$1 AND period_month=$2 AND finding_id=$3 AND version::text=$8
          AND ($7::bigint IS NULL OR task_id IS NULL OR task_id=$7 OR NOT ${liveTaskExistsSql})
        RETURNING ${columns}`,
      [...params, input.version]);
  const row = result.rows[0];
  if (!row) throw Object.assign(new Error('Проверку уже изменили. Обновите список и сравните результат.'), { status: 409 });
  return toReview(row, await visibleTaskIds(row.taskId ? [Number(row.taskId)] : [], viewer));
}
