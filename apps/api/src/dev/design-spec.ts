// Путь дизайна в задаче разработки: связь «ждёт макет», кадр Figma, согласование
// и мягкое (неблокирующее) предупреждение при начале разработки (GitLab #430).
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, recordReadScopeSql, recordVisibleTo, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { t } from '@avateam/shared';

export const MAX_FIGMA_URL_LEN = 2000;
const FIGMA_HOSTS = new Set(['figma.com', 'www.figma.com']);

export interface DesignReadinessInput {
  /** Направление работы задачи: для самой дизайн-задачи ('design') предупреждение не показывается. */
  discipline?: string | null;
  /** Текущий или целевой статус/этап ('in_progress', 'active', 'review' и др.). */
  statusKey?: string | null;
  targetStage?: string | null;
  designTaskId?: number | null;
  designTaskClosed?: boolean | null;
  figmaUrl?: string | null;
  approvedAt?: string | null;
}

export interface DesignReadinessWarning {
  code: 'design_task_open' | 'design_not_approved';
  level: 'warning';
  /** Предупреждение всегда мягкое: переход и работа с задачей никогда не блокируются. */
  blocking: false;
  message: string;
}

export interface LinkedDesignTask {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  statusKey: string | null;
  closed: boolean;
  hidden?: boolean;
}

export interface TaskDesignSpec {
  recordId: number;
  designTaskId: number | null;
  designTask: LinkedDesignTask | null;
  figmaUrl: string | null;
  approvedBy: number | null;
  approvedByName: string | null;
  approvedAt: string | null;
  warning: DesignReadinessWarning | null;
  canEdit: boolean;
  canApprove: boolean;
}

export interface UpdateTaskDesignInput {
  designTaskId?: number | null;
  figmaUrl?: string | null;
}

/**
 * Строгая проверка ссылки на Figma: только HTTPS и домен figma.com / www.figma.com
 * с непустым путём файла/кадра, без учётных данных в URL.
 */
export function normalizeFigmaUrl(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_FIGMA_URL_LEN) {
    throw httpError(400, t('Ссылка Figma длиннее {v0} символов', { v0: MAX_FIGMA_URL_LEN }));
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw httpError(400, 'Укажите корректную ссылку Figma (https://figma.com/… или https://www.figma.com/…)');
  }
  if (parsed.protocol !== 'https:') {
    throw httpError(400, 'Ссылка на макет Figma должна начинаться с https://');
  }
  if (!FIGMA_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw httpError(400, 'Поддерживаются только ссылки на figma.com и www.figma.com');
  }
  if (parsed.username || parsed.password) {
    throw httpError(400, 'Ссылка Figma не должна содержать учётные данные');
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw httpError(400, 'Укажите ссылку на конкретный файл или кадр Figma');
  }
  return parsed.toString();
}

/**
 * Мягкое предупреждение при старте/переносе задачи разработки с несогласованным макетом.
 * Никогда не блокирует переходы (blocking: false).
 */
export function designReadinessWarning(task: DesignReadinessInput): DesignReadinessWarning | null {
  const discipline = (task.discipline ?? '').trim().toLowerCase();
  if (discipline === 'design') return null;

  const hasDesignLink = task.designTaskId != null || Boolean(task.figmaUrl?.trim());
  if (!hasDesignLink) return null;
  if (task.approvedAt) return null;

  if (task.designTaskId != null && task.designTaskClosed === false) {
    return {
      code: 'design_task_open',
      level: 'warning',
      blocking: false,
      message: 'Задача ждёт макет: связанная задача дизайна ещё не закрыта, а макет не согласован.',
    };
  }

  return {
    code: 'design_not_approved',
    level: 'warning',
    blocking: false,
    message: 'Макет Figma ещё не согласован. Переход не заблокирован, но лучше подтвердить макет до начала разработки.',
  };
}

interface RawDesignRow {
  recordId: string;
  designTaskId: string | null;
  figmaUrl: string | null;
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: Date | string | null;
}

interface RawTaskMetaRow {
  discipline: string | null;
  statusKey: string | null;
}

async function assertStaff(viewer: Viewer): Promise<void> {
  if (viewer.isStaff === false) {
    throw httpError(403, 'Раздел дизайна задач доступен только сотрудникам');
  }
}

async function mayChangeTask(recordId: number, userId: number): Promise<boolean> {
  try {
    await assertMayChangeTask(recordId, userId);
    return true;
  } catch {
    return false;
  }
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

async function resolveLinkedDesignTask(
  acc: number,
  designTaskId: number | null,
  viewer: Viewer,
): Promise<LinkedDesignTask | null> {
  if (designTaskId == null) return null;
  const params: unknown[] = [acc, designTaskId];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, [designTaskId]));
  const { rows } = await pool.query<{
    id: string;
    title: string | null;
    statusName: string | null;
    statusKey: string | null;
    open: boolean;
  }>(
    `SELECT r.id, r.title, s.name AS "statusName", s.key AS "statusKey", ${RECORD_OPEN_SQL} AS open
       FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.id = $2 AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  const found = rows[0];
  if (!found) {
    // Задача в закрытом проекте или удалена — не раскрываем её название.
    return {
      id: 0,
      key: 'Скрыто',
      title: 'Скрытая задача дизайна',
      statusName: null,
      statusKey: null,
      closed: false,
      hidden: true,
    };
  }
  const id = Number(found.id);
  const keyMap = await projectKeysOfRecords([id], acc);
  const keyOf = taskKeyFormatter(keyMap);
  return {
    id,
    key: keyOf(id),
    title: (found.title ?? '').trim() || `#${id}`,
    statusName: found.statusName ?? null,
    statusKey: found.statusKey ?? null,
    closed: !found.open,
    hidden: false,
  };
}

export async function getTaskDesign(recordId: number, viewer: Viewer): Promise<TaskDesignSpec> {
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await recordVisibleTo(recordId, viewer))) {
      throw httpError(404, 'Задача не найдена');
    }
    const acc = await accountId();
    const [designRes, metaRes, editable] = await Promise.all([
      pool.query<RawDesignRow>(
        `SELECT d.record_id AS "recordId",
                d.design_task_id AS "designTaskId",
                d.figma_url AS "figmaUrl",
                d.approved_by AS "approvedBy",
                ${displayNameSql('u')} AS "approvedByName",
                d.approved_at AS "approvedAt"
           FROM dev_task_design d
           LEFT JOIN users u ON u.id = d.approved_by
          WHERE d.account_id = $1 AND d.record_id = $2`,
        [acc, recordId],
      ),
      pool.query<RawTaskMetaRow>(
        `SELECT NULLIF(btrim(COALESCE(r.data->>'discipline', '')), '') AS discipline,
                s.key AS "statusKey"
           FROM records r
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE r.account_id = $1 AND r.id = $2 AND r.deleted_at IS NULL`,
        [acc, recordId],
      ),
      viewer.isStaff === false ? Promise.resolve(false) : mayChangeTask(recordId, viewer.userId),
    ]);

    const row = designRes.rows[0];
    const meta = metaRes.rows[0];
    const designTaskId = row?.designTaskId != null ? Number(row.designTaskId) : null;
    const designTask = await resolveLinkedDesignTask(acc, designTaskId, viewer);
    const figmaUrl = row?.figmaUrl ?? null;
    const approvedAt = isoOrNull(row?.approvedAt);
    const approvedBy = row?.approvedBy != null ? Number(row.approvedBy) : null;
    const approvedByName = approvedAt ? ((row?.approvedByName ?? '').trim() || null) : null;

    const warning = designReadinessWarning({
      discipline: meta?.discipline ?? null,
      statusKey: meta?.statusKey ?? null,
      designTaskId: designTask?.hidden ? designTaskId : (designTask?.id ?? designTaskId),
      designTaskClosed: designTask ? designTask.closed : null,
      figmaUrl,
      approvedAt,
    });

    return {
      recordId,
      designTaskId: designTask?.hidden ? null : designTaskId,
      designTask,
      figmaUrl,
      approvedBy,
      approvedByName,
      approvedAt,
      warning,
      canEdit: editable,
      canApprove: editable,
    };
  });
}

export async function updateTaskDesign(
  recordId: number,
  input: UpdateTaskDesignInput,
  viewer: Viewer,
): Promise<TaskDesignSpec> {
  await assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await recordVisibleTo(recordId, viewer))) {
      throw httpError(404, 'Задача не найдена');
    }
    await assertMayChangeTask(recordId, viewer.userId);

    if (input.designTaskId != null && input.designTaskId === recordId) {
      throw httpError(400, 'Нельзя указать задачу в качестве собственного макета');
    }

    const acc = await accountId();
    const updateFigmaUrl = input.figmaUrl !== undefined;
    const normalizedFigmaUrl = updateFigmaUrl ? normalizeFigmaUrl(input.figmaUrl) : null;

    await tx(async (c) => {
      // Блокируем строку задачи, чтобы сериализовать конкурентные INSERT и UPDATE
      // в dev_task_design (в том числе когда строки в dev_task_design ещё нет).
      const lockedRecord = await c.query<{ id: string }>(
        `SELECT id
           FROM records
          WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL
          FOR UPDATE`,
        [recordId, acc],
      );
      if (!lockedRecord.rows[0]) {
        throw httpError(404, 'Задача не найдена');
      }

      const existingRes = await c.query<{ designTaskId: string | null; figmaUrl: string | null }>(
        `SELECT design_task_id AS "designTaskId", figma_url AS "figmaUrl"
           FROM dev_task_design
          WHERE account_id = $1 AND record_id = $2
          FOR UPDATE`,
        [acc, recordId],
      );
      const existing = existingRes.rows[0];
      const prevDesignTaskId = existing?.designTaskId != null ? Number(existing.designTaskId) : null;
      const prevFigmaUrl = existing?.figmaUrl ?? null;

      // Если привязана живая, но скрытая от зрителя задача дизайна, клиент получил designTaskId: null
      // и не должен случайно удалять или подменять эту связь при правке ссылки Figma (#746).
      // Если прежняя задача дизайна уже мягко удалена (deleted_at IS NOT NULL), не блокируем
      // отвязку (designTaskId: null) или замену на другую задачу.
      let prevDesignTaskHidden = false;
      if (prevDesignTaskId != null && input.designTaskId !== undefined) {
        const liveRes = await c.query(
          `SELECT 1
             FROM records
            WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL`,
          [prevDesignTaskId, acc],
        );
        if (liveRes.rows.length > 0 && !(await recordVisibleTo(prevDesignTaskId, viewer))) {
          prevDesignTaskHidden = true;
        }
      }

      if (prevDesignTaskHidden && input.designTaskId !== null) {
        throw httpError(403, t('Нельзя изменить скрытую задачу дизайна — нет доступа к связанной задаче'));
      }

      const keepHiddenDesignTask = prevDesignTaskHidden && input.designTaskId === null;
      const updateDesignTask = input.designTaskId !== undefined && !keepHiddenDesignTask;
      const nextDesignTaskId = updateDesignTask ? input.designTaskId! : prevDesignTaskId;
      const nextFigmaUrl = updateFigmaUrl ? normalizedFigmaUrl : prevFigmaUrl;

      if (updateDesignTask && nextDesignTaskId != null && nextDesignTaskId !== prevDesignTaskId) {
        if (!(await recordVisibleTo(nextDesignTaskId, viewer))) {
          throw httpError(404, 'Связанная задача дизайна не найдена');
        }
      }

      // Если ссылка на макет сменилась на другую или все дизайн-привязки сняты,
      // прежнее согласование сбрасывается, чтобы не вводить в заблуждение.
      const figmaChanged = updateFigmaUrl && nextFigmaUrl !== prevFigmaUrl;
      const emptied = nextDesignTaskId === null && nextFigmaUrl === null;
      const resetApproval = figmaChanged || emptied;

      await c.query(
        `INSERT INTO dev_task_design (
           record_id, account_id, design_task_id, figma_url, updated_by, updated_at
         ) VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (record_id) DO UPDATE SET
           design_task_id = CASE WHEN $7::boolean THEN EXCLUDED.design_task_id ELSE dev_task_design.design_task_id END,
           figma_url      = CASE WHEN $8::boolean THEN EXCLUDED.figma_url ELSE dev_task_design.figma_url END,
           approved_by    = CASE WHEN $6::boolean THEN NULL ELSE dev_task_design.approved_by END,
           approved_at    = CASE WHEN $6::boolean THEN NULL ELSE dev_task_design.approved_at END,
           updated_by     = EXCLUDED.updated_by,
           updated_at     = now()`,
        [recordId, acc, nextDesignTaskId, nextFigmaUrl, viewer.userId, resetApproval, updateDesignTask, updateFigmaUrl],
      );
    });

    return getTaskDesign(recordId, viewer);
  });
}

export async function approveDesign(recordId: number, viewer: Viewer): Promise<TaskDesignSpec> {
  await assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await recordVisibleTo(recordId, viewer))) {
      throw httpError(404, 'Задача не найдена');
    }
    await assertMayChangeTask(recordId, viewer.userId);
    const acc = await accountId();
    const { rows } = await pool.query<{ designTaskId: string | null; figmaUrl: string | null }>(
      `SELECT design_task_id AS "designTaskId", figma_url AS "figmaUrl"
         FROM dev_task_design
        WHERE account_id = $1 AND record_id = $2`,
      [acc, recordId],
    );
    const current = rows[0];
    if (!current || (current.designTaskId == null && !current.figmaUrl)) {
      throw httpError(400, 'Сначала привяжите ссылку Figma или задачу дизайна, чтобы согласовать макет');
    }
    await pool.query(
      `UPDATE dev_task_design
          SET approved_by = $3, approved_at = now(), updated_by = $3, updated_at = now()
        WHERE account_id = $1 AND record_id = $2`,
      [acc, recordId, viewer.userId],
    );
    return getTaskDesign(recordId, viewer);
  });
}

export async function clearDesignApproval(recordId: number, viewer: Viewer): Promise<TaskDesignSpec> {
  await assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await recordVisibleTo(recordId, viewer))) {
      throw httpError(404, 'Задача не найдена');
    }
    await assertMayChangeTask(recordId, viewer.userId);
    const acc = await accountId();
    await pool.query(
      `UPDATE dev_task_design
          SET approved_by = NULL, approved_at = NULL, updated_by = $3, updated_at = now()
        WHERE account_id = $1 AND record_id = $2`,
      [acc, recordId, viewer.userId],
    );
    return getTaskDesign(recordId, viewer);
  });
}
