// Синхронизация GitLab issue → задача ERP (GitLab #313, #315).
//
// Один модуль для обоих путей — вебхука (object_kind: 'issue') и исторического
// backfill (tools/gitlab-issue-backfill.mjs):
//   • идемпотентность через таблицу git_issue_links (account_id, repo_path, issue_iid);
//   • действия open / update / close / reopen;
//   • защита от петель: события от erp-sync или с маркером <!-- erp-origin --> пропускаем;
//   • приоритет мапится ТОЛЬКО из явной метки Приоритет::P0–P3 / P0–P3 — без метки
//     задача попадает во входящие без выдуманного приоритета.
import { createHash } from 'node:crypto';
import { normalizeTaskSeverity } from '@avateam/shared';
import { z } from 'zod';
import { pool } from '../db.js';
import { assignNextDutyUser } from '../dev/intake-duty.js';
import { adoptRecordIntoProject, projectForRepo } from '../dev/project-repo.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { normalizeRecordDate } from '../record-dates.js';
import { addComment, setStatus, updateRecordWithoutResult } from '../records.js';
import { createGitLabTask } from '../records/mutations.js';
import { sanitizePageHtml, saveRecordPage } from '../record-page/model.js';
import { linkDuplicateRecord, resolveOriginalRecordId } from '../links.js';
import { log } from '../logger.js';
import { actorOf, esc, integrationActor, type GitEventContext } from './gitlab.js';
import {
  extractLabelNames,
  isErpSyncOrigin,
  normalizeRepoPath,
  parseGitLabArea,
  parseGitLabPriority,
  parseGitLabSeverity,
  type GitLabIssueLabel,
  type NormalizedSeverity,
  type ParsedGitLabPriority,
} from './gitlab-issue-labels.js';

export {
  ERP_ORIGIN_MARKER,
  ERP_SYNC_USERNAME,
  extractLabelNames,
  isErpSyncOrigin,
  normalizeRepoPath,
  parseGitLabArea,
  parseGitLabPriority,
  parseGitLabSeverity,
  type GitLabIssueLabel,
  type NormalizedSeverity,
  type ParsedGitLabPriority,
  type ParsedGitLabSeverity,
} from './gitlab-issue-labels.js';
export {
  closeGitLabIssueForRecord,
  gitLabWriteAccess,
  reopenGitLabIssueForRecord,
  type CloseGitLabIssueDeps,
  type CloseGitLabIssueResult,
} from './gitlab-issue-outbound.js';

const lg = log('gitlab-issue');
const SUPPORTED_ACTIONS = new Set(['open', 'update', 'close', 'reopen']);

export type GitLabIssueAction = 'open' | 'update' | 'close' | 'reopen';

export interface GitlabIssueEvent {
  object_kind: 'issue';
  event_type?: string;
  user?: { id?: number; username?: string; email?: string; name?: string };
  project?: {
    id?: number;
    name?: string;
    path_with_namespace?: string;
    web_url?: string;
  };
  object_attributes?: {
    id?: number;
    iid?: number;
    title?: string;
    description?: string | null;
    state?: string;
    action?: string;
    url?: string;
    labels?: GitLabIssueLabel[];
    due_date?: string | null;
    updated_at?: string;
    author_id?: number;
  };
  labels?: GitLabIssueLabel[];
  changes?: {
    title?: { previous?: unknown; current?: unknown };
    description?: { previous?: unknown; current?: unknown };
    due_date?: { previous?: unknown; current?: unknown };
    [key: string]: unknown;
  };
}

export interface GitLabIssueInput {
  repoPath: string;
  iid: number;
  issueId?: number | null;
  title: string;
  description?: string | null;
  state?: string | null;
  action?: string | null;
  webUrl?: string | null;
  labels?: readonly GitLabIssueLabel[];
  authorUsername?: string | null;
  authorEmail?: string | null;
  dueDate?: string | null;
  dueDateChanged?: boolean;
  previousDueDate?: string | null;
  updatedAt?: string;
  byIssueAuthor?: boolean;
  /** Вебхук GitLab явно сообщил о правке заголовка (`changes.title`); для backfill — `undefined`. */
  titleChanged?: boolean;
  /** Вебхук GitLab явно сообщил о правке описания (`changes.description`); для backfill — `undefined`. */
  descriptionChanged?: boolean;
}

export interface SyncGitLabIssueOptions {
  /** Метка партии переноса (backfill): пишется в git_issue_links.source_tag и data._sourceTag. */
  sourceTag?: string | null;
  /** Подавлять уведомления и брать системного актора (для массового backfill). */
  silent?: boolean;
  /** Проект ERP, к которому привязать новую задачу. */
  projectId?: number | null;
  /** Существующая запись ERP, дублем которой нужно связать синхронизированную задачу. */
  duplicateOfRecordId?: number | null;
}

export interface SyncGitLabIssueResult {
  outcome: 'created' | 'updated' | 'ignored';
  reason?: 'loop_guard' | 'unsupported_action' | 'invalid_payload' | 'race_dedup';
  recordId: number | null;
  created: boolean;
  statusTo: string | null;
  priority: 1 | 2 | 3 | null;
  severity?: NormalizedSeverity | null;
  area?: string | null;
  assignedDutyUserId?: number | null;
  wokeFromSnooze?: boolean;
  duplicateOf: number | null;
}

export interface ExistingIssueLink {
  recordId: number;
  deleted: boolean;
  statusKey: string | null;
  title: string;
  dueAt?: string | null;
  data: Record<string, unknown>;
}

export interface SyncGitLabIssueDeps {
  accountId: () => Promise<number>;
  accountTimezone: () => Promise<string>;
  resolveActor: (username: string | null | undefined, email: string | null | undefined, silent: boolean) => Promise<number>;
  findIssueLink: (acc: number, repoPath: string, issueIid: number) => Promise<ExistingIssueLink | null>;
  insertIssueLink: (
    acc: number,
    link: {
      repoPath: string;
      issueIid: number;
      issueId: number | null;
      recordId: number;
      webUrl: string | null;
      sourceTag: string | null;
    },
  ) => Promise<{ inserted: boolean; winnerRecordId: number }>;
  rebindIssueLink: (
    acc: number,
    link: {
      repoPath: string;
      issueIid: number;
      issueId: number | null;
      recordId: number;
      webUrl: string | null;
      sourceTag: string | null;
    },
  ) => Promise<void>;
  touchIssueLink: (
    acc: number,
    repoPath: string,
    issueIid: number,
    patch: { issueId: number | null; webUrl: string | null },
  ) => Promise<void>;
  softDeleteOrphanRecord: (acc: number, recordId: number) => Promise<void>;
  createTaskRecord: (
    input: {
      objectTypeKey: 'task';
      title: string;
      statusKey: string;
      projectId?: number | null;
      dueAt?: string | null;
      data: Record<string, unknown>;
    },
    actorId: number,
    silent: boolean,
  ) => Promise<{ id: number }>;
  updateTaskRecord: (
    id: number,
    patch: {
      title?: string; data?: Record<string, unknown>; dueAt?: string | null;
      expectedDueAt?: string | null; expectedGitLabDeadline?: unknown;
    },
  ) => Promise<void>;
  setTaskStatus: (
    id: number,
    statusKey: string,
    actorId: number,
    opts: { system: true; silent?: boolean },
  ) => Promise<void>;
  saveTaskPage: (recordId: number, html: string, actorId: number) => Promise<void>;
  isTaskPageEditedInErp: (recordId: number, actorId: number) => Promise<boolean>;
  addTaskComment: (recordId: number, text: string, actorId: number) => Promise<void>;
  linkDuplicate: (fromId: number, toId: number) => Promise<{ created: boolean }>;
  resolveOriginal: (recordId: number) => Promise<number>;
  ensureIntakeOpen: (acc: number, recordId: number) => Promise<void>;
  assignNextDuty: (acc: number, recordId: number, projectId: number | null | undefined) => Promise<number | null>;
  wakeSnoozedOnAuthorReply: (acc: number, recordId: number) => Promise<boolean>;
}

export interface TaskPageEditCheckRow {
  content: string | null;
  updatedAt: Date | string | null;
  linkCreatedAt: Date | string | null;
  pageSyncedHash: string | null;
  hasErpPageEdit: boolean;
}

/** SHA-256 от очищенного HTML страницы задачи — сверка правок в ERP без зависимости от updated_at ссылки (#583). */
export function hashIssuePageHtml(html: string): string {
  return createHash('sha256').update(sanitizePageHtml(html)).digest('hex');
}

function toMs(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Определяет, редактировали ли описание задачи вручную в ERP (#583):
 *  1) явная правка страницы из ERP (`record_actions` с `source = 'erp'`) всегда защищает страницу;
 *  2) при наличии `pageSyncedHash` в `records.data._gitlabIssue` сверяем содержимое напрямую —
 *     касания `git_issue_links.updated_at` (метки/сроки) и смена автора в GitLab не сбивают проверку;
 *  3) для старых записей без `pageSyncedHash` доверяем только первичному окну создания ссылки,
 *     иначе считаем страницу правленной (защита от перезаписи ручных правок).
 */
export function detectTaskPageEditedInErp(row: TaskPageEditCheckRow | null | undefined): boolean {
  if (!row) return false;
  const updatedMs = toMs(row.updatedAt);
  if (updatedMs == null) return false;
  if (row.hasErpPageEdit) return true;
  if (row.pageSyncedHash) {
    return hashIssuePageHtml(row.content ?? '') !== row.pageSyncedHash;
  }
  const linkCreatedMs = toMs(row.linkCreatedAt);
  if (linkCreatedMs != null && updatedMs <= linkCreatedMs + 1000) {
    return false;
  }
  return true;
}

/** Безопасный HTML страницы задачи ERP на основе описания GitLab issue. */
export function renderIssuePageHtml(input: {
  repoPath: string;
  iid: number;
  description?: string | null;
  webUrl?: string | null;
  labels?: readonly string[];
}): string {
  const refLabel = `${input.repoPath}#${input.iid}`;
  const sourceLink = input.webUrl
    ? `<a href="${esc(input.webUrl)}">${esc(refLabel)}</a>`
    : `<code>${esc(refLabel)}</code>`;
  const parts: string[] = [
    `<p><strong>Источник:</strong> GitLab ${sourceLink}</p>`,
  ];
  if (input.labels && input.labels.length > 0) {
    parts.push(`<p><strong>Метки GitLab:</strong> ${input.labels.map((l) => `<code>${esc(l)}</code>`).join(' ')}</p>`);
  }
  const body = (input.description ?? '').trim();
  if (body) {
    const paragraphs = body
      .split(/\r?\n\s*\r?\n/)
      .map((block) => `<p>${esc(block.trim()).replace(/\r?\n/g, '<br>')}</p>`);
    parts.push(...paragraphs);
  }
  return parts.join('');
}

const issueDate = z.string().date().nullable();

/** Преобразовать тело вебхука `object_kind: 'issue'` в общий вход `syncGitLabIssue`. */
export function normalizeIssueEvent(ev: GitlabIssueEvent, ctx?: GitEventContext): GitLabIssueInput | null {
  const attrs = ev.object_attributes;
  if (!attrs || !Number.isSafeInteger(attrs.iid) || (attrs.iid ?? 0) <= 0) return null;
  const repoPath = normalizeRepoPath(ev.project?.path_with_namespace ?? ctx?.repo?.projectPath);
  if (!repoPath) return null;
  const mergedLabels = [
    ...(attrs.labels ?? []),
    ...(ev.labels ?? []),
  ];
  const rawChange = ev.changes?.due_date;
  const changedDue = rawChange && typeof rawChange === 'object' ? rawChange : undefined;
  const due = issueDate.safeParse(changedDue && 'current' in changedDue ? changedDue.current : attrs.due_date);
  const previous = issueDate.safeParse(changedDue?.previous);
  return {
    repoPath,
    iid: attrs.iid!,
    issueId: Number.isSafeInteger(attrs.id) ? attrs.id! : null,
    title: String(attrs.title ?? '').trim() || `GitLab #${attrs.iid}`,
    description: attrs.description ?? null,
    state: attrs.state ?? null,
    action: attrs.action ?? null,
    webUrl: attrs.url ?? (ev.project?.web_url ? `${ev.project.web_url.replace(/\/+$/, '')}/-/issues/${attrs.iid}` : null),
    labels: mergedLabels,
    authorUsername: ev.user?.username ?? null,
    authorEmail: ev.user?.email ?? null,
    dueDate: due.success ? due.data : undefined,
    dueDateChanged: !!changedDue && due.success,
    previousDueDate: previous.success ? previous.data : undefined,
    updatedAt: attrs.updated_at,
    byIssueAuthor: Number.isSafeInteger(attrs.author_id) && (attrs.author_id ?? 0) > 0 && ev.user?.id === attrs.author_id,
    titleChanged: Boolean(ev.changes && 'title' in ev.changes),
    descriptionChanged: Boolean(ev.changes && 'description' in ev.changes),
  };
}

const defaultDeps: SyncGitLabIssueDeps = {
  accountId,
  accountTimezone,
  async resolveActor(username, email, silent) {
    if (silent) return integrationActor();
    return actorOf(username ?? undefined, email ?? undefined);
  },
  async findIssueLink(acc, repoPath, issueIid) {
    const { rows } = await pool.query<{
      recordId: number;
      deletedAt: Date | null;
      dueAt: Date | null;
      statusKey: string | null;
      title: string;
      data: Record<string, unknown> | null;
    }>(
      `SELECT l.record_id AS "recordId",
              r.deleted_at AS "deletedAt",
              r.due_at AS "dueAt",
              s.key AS "statusKey",
              r.title,
              r.data
         FROM git_issue_links l
         JOIN records r ON r.id = l.record_id AND r.account_id = l.account_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE l.account_id = $1 AND l.repo_path = $2 AND l.issue_iid = $3
        LIMIT 1`,
      [acc, repoPath, issueIid],
    );
    const row = rows[0];
    if (!row) return null;
    return {
      recordId: Number(row.recordId),
      deleted: row.deletedAt != null,
      dueAt: row.dueAt?.toISOString() ?? null,
      statusKey: row.statusKey ?? null,
      title: row.title ?? '',
      data: row.data && typeof row.data === 'object' ? row.data : {},
    };
  },
  async insertIssueLink(acc, link) {
    const ins = await pool.query<{ recordId: number }>(
      `INSERT INTO git_issue_links (account_id, repo_path, issue_iid, issue_id, record_id, web_url, source_tag)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (account_id, repo_path, issue_iid) DO NOTHING
       RETURNING record_id AS "recordId"`,
      [acc, link.repoPath, link.issueIid, link.issueId, link.recordId, link.webUrl, link.sourceTag],
    );
    if (ins.rows[0]) return { inserted: true, winnerRecordId: Number(ins.rows[0].recordId) };
    const existing = await pool.query<{ recordId: number }>(
      `SELECT record_id AS "recordId" FROM git_issue_links
        WHERE account_id = $1 AND repo_path = $2 AND issue_iid = $3 LIMIT 1`,
      [acc, link.repoPath, link.issueIid],
    );
    return { inserted: false, winnerRecordId: Number(existing.rows[0]?.recordId ?? link.recordId) };
  },
  async rebindIssueLink(acc, link) {
    await pool.query(
      `UPDATE git_issue_links
          SET record_id = $4,
              issue_id = COALESCE($5, issue_id),
              web_url = COALESCE($6, web_url),
              source_tag = COALESCE($7, source_tag),
              updated_at = now()
        WHERE account_id = $1 AND repo_path = $2 AND issue_iid = $3`,
      [acc, link.repoPath, link.issueIid, link.recordId, link.issueId, link.webUrl, link.sourceTag],
    );
  },
  async touchIssueLink(acc, repoPath, issueIid, patch) {
    await pool.query(
      `UPDATE git_issue_links
          SET issue_id = COALESCE($4, issue_id),
              web_url = COALESCE($5, web_url),
              updated_at = now()
        WHERE account_id = $1 AND repo_path = $2 AND issue_iid = $3`,
      [acc, repoPath, issueIid, patch.issueId, patch.webUrl],
    );
  },
  async softDeleteOrphanRecord(acc, recordId) {
    await pool.query(
      'UPDATE records SET deleted_at = now(), updated_at = now() WHERE id = $1 AND account_id = $2',
      [recordId, acc],
    );
  },
  async createTaskRecord(input, actorId, silent) {
    // Автор задачи не найден в ERP — она заведена служебной учёткой. Исполнителем та быть
    // не может: задача честно стоит без исполнителя, и это видно в «Разборе» и загрузке.
    const byBot = actorId === await integrationActor();
    const created = await createGitLabTask({ ...input, assigneeIds: [] }, actorId, silent, !byBot);
    return { id: Number(created.id) };
  },
  async updateTaskRecord(id, patch) {
    // Системная синхронизация идёт с actorId = null (роль owner), чтобы правка
    // issue другим разработчиком в GitLab не падала с 403 при смене исполнителя в ERP.
    const { expectedDueAt, expectedGitLabDeadline, ...changes } = patch;
    await updateRecordWithoutResult(id, changes, null, expectedDueAt, expectedGitLabDeadline);
  },
  async setTaskStatus(id, statusKey, actorId, opts) {
    await setStatus(id, statusKey, actorId, opts);
  },
  async saveTaskPage(recordId, html, actorId) {
    await saveRecordPage(recordId, html, actorId, {
      source: 'gitlab',
      gitlabSyncedHash: hashIssuePageHtml(html),
    });
  },
  async isTaskPageEditedInErp(recordId) {
    const acc = await accountId();
    const { rows } = await pool.query<TaskPageEditCheckRow>(
      `SELECT p.content,
              p.updated_at AS "updatedAt",
              l.created_at AS "linkCreatedAt",
              r.data->'_gitlabIssue'->>'pageSyncedHash' AS "pageSyncedHash",
              EXISTS (
                SELECT 1 FROM record_actions a
                 WHERE a.record_id = p.record_id
                   AND a.type = 'system'
                   AND a.payload->>'kind' = 'page'
                   AND a.payload->>'source' = 'erp'
              ) AS "hasErpPageEdit"
         FROM record_pages p
         JOIN records r ON r.id = p.record_id AND r.account_id = p.account_id
         LEFT JOIN git_issue_links l
           ON l.account_id = p.account_id AND l.record_id = p.record_id
        WHERE p.account_id = $1 AND p.record_id = $2
        LIMIT 1`,
      [acc, recordId],
    );
    return detectTaskPageEditedInErp(rows[0]);
  },
  async addTaskComment(recordId, text, actorId) {
    await addComment(recordId, text, actorId, { system: true });
  },
  linkDuplicate: linkDuplicateRecord,
  resolveOriginal: resolveOriginalRecordId,
  async ensureIntakeOpen(acc, recordId) {
    await pool.query(
      `INSERT INTO dev_intake_state (record_id, account_id, state)
       VALUES ($1, $2, 'open')
       ON CONFLICT (record_id) DO NOTHING`,
      [recordId, acc],
    );
  },
  assignNextDuty: assignNextDutyUser,
  async wakeSnoozedOnAuthorReply(acc, recordId) {
    const { rowCount } = await pool.query(
      `UPDATE dev_intake_state
          SET state = 'open',
              wait_author_reply = FALSE,
              snoozed_until = NULL,
              updated_at = now()
        WHERE account_id = $1
          AND record_id = $2
          AND state = 'snoozed'
          AND wait_author_reply = TRUE`,
      [acc, recordId],
    );
    return (rowCount ?? 0) > 0;
  },
};

function resolveEffectiveAction(input: GitLabIssueInput): GitLabIssueAction | null {
  const raw = (input.action ?? '').trim().toLowerCase();
  if (raw) {
    return SUPPORTED_ACTIONS.has(raw) ? (raw as GitLabIssueAction) : null;
  }
  return (input.state ?? '').trim().toLowerCase() === 'closed' ? 'close' : 'open';
}

const deadlineState = z.object({
  date: issueDate, syncedDueAt: z.string().datetime().nullable(), conflict: z.boolean(),
  updatedAt: z.string().datetime().optional(), needsReview: z.boolean().optional(),
});
type DeadlineState = z.infer<typeof deadlineState>;

/** GitLab управляет сроком до первой ручной правки в ERP. Сравниваем
 * полный момент, чтобы не потерять даже перенос внутри одного дня. */
async function reconcileDeadline(
  input: GitLabIssueInput, existing: ExistingIssueLink | null, deps: SyncGitLabIssueDeps,
): Promise<{ state?: DeadlineState; dueAt?: string | null }> {
  const issue = existing?.data._gitlabIssue as Record<string, unknown> | undefined;
  const stored = deadlineState.safeParse(issue?.deadline);
  const state = stored.success ? stored.data : undefined;
  const date = issueDate.safeParse(input.dueDate);
  if (!date.success || (existing && !input.dueDateChanged)) return { state };
  // Сравниваем время изменения issue, а не время доставки вебхука. Встречаются
  // ISO 8601 и «YYYY-MM-DD HH:MM:SS UTC». Без зоны местное время неоднозначно.
  const rawTime = input.updatedAt;
  const time = typeof rawTime === 'string' && /(?:Z|UTC|[+-]\d\d:?\d\d)$/.test(rawTime) ? Date.parse(rawTime) : NaN;
  const updatedAt = Number.isFinite(time) ? new Date(time).toISOString() : undefined;
  if (state) {
    if (updatedAt && state.updatedAt && updatedAt < state.updatedAt) return { state };
    if (date.data === state.date && !state.needsReview) {
      return { state: updatedAt ? { ...state, updatedAt } : state };
    }
    const gap = input.previousDueDate !== undefined && input.previousDueDate !== state.date;
    const newer = updatedAt && (!state.updatedAt || updatedAt > state.updatedAt);
    if (!newer && (gap || state.needsReview || (updatedAt && updatedAt === state.updatedAt))) {
      return { state: { ...state, needsReview: true, conflict: true } };
    }
  }
  const zone = await deps.accountTimezone();
  const dueAt = normalizeRecordDate(date.data, 'due', zone);
  const current = existing?.dueAt ?? null;
  // Встречаются старые привязки без снимка. Берём начальную дату из changes.due_date.previous.
  const baseline = state ? state.syncedDueAt : normalizeRecordDate(input.previousDueDate, 'due', zone) ?? null;
  if (existing && current !== dueAt && (current !== baseline || (state?.conflict && !state.needsReview))) {
    return { state: { date: date.data, syncedDueAt: baseline, conflict: true, updatedAt } };
  }
  return { state: { date: date.data, syncedDueAt: dueAt, conflict: false, updatedAt }, dueAt };
}

function buildGitLabIssueMeta(
  repoPath: string,
  input: GitLabIssueInput,
  labels: readonly string[],
  parsedPriority: ParsedGitLabPriority | null,
): Record<string, unknown> {
  return {
    repoPath,
    iid: input.iid,
    ...(input.issueId != null ? { id: input.issueId } : {}),
    ...(input.webUrl ? { webUrl: input.webUrl } : {}),
    state: (input.state ?? (input.action === 'close' ? 'closed' : 'opened')).toLowerCase(),
    labels: [...labels],
    ...(parsedPriority ? { priorityLabel: parsedPriority.label } : {}),
  };
}

/**
 * Идемпотентная синхронизация GitLab issue → задача ERP.
 * Используется и вебхуком (`handleIssueEvent`), и backfill-скриптом (`tools/gitlab-issue-backfill.mjs`).
 */
export async function syncGitLabIssue(
  input: GitLabIssueInput,
  opts: SyncGitLabIssueOptions = {},
  customDeps: Partial<SyncGitLabIssueDeps> = {},
): Promise<SyncGitLabIssueResult> {
  const deps: SyncGitLabIssueDeps = { ...defaultDeps, ...customDeps };

  const repoPath = normalizeRepoPath(input.repoPath);
  if (!repoPath || !Number.isSafeInteger(input.iid) || input.iid <= 0) {
    return { outcome: 'ignored', reason: 'invalid_payload', recordId: null, created: false, statusTo: null, priority: null, duplicateOf: null };
  }

  if (isErpSyncOrigin(input)) {
    return { outcome: 'ignored', reason: 'loop_guard', recordId: null, created: false, statusTo: null, priority: null, duplicateOf: null };
  }

  const action = resolveEffectiveAction(input);
  if (!action) {
    return { outcome: 'ignored', reason: 'unsupported_action', recordId: null, created: false, statusTo: null, priority: null, duplicateOf: null };
  }

  const acc = await deps.accountId();
  const silent = opts.silent === true;
  const actorId = await deps.resolveActor(input.authorUsername, input.authorEmail, silent);
  const labels = extractLabelNames(input.labels);
  const parsedPriority = parseGitLabPriority(labels);
  const parsedSeverity = parseGitLabSeverity(labels);
  // В API GitLab оставляем critical/high/medium/low. В records.data все пути пишут P0–P3.
  const taskSeverity = normalizeTaskSeverity(parsedSeverity?.severity);
  const parsedArea = parseGitLabArea(labels);
  const effectivePriority = parsedPriority?.priority ?? parsedSeverity?.priority ?? null;
  const title = input.title.trim() || `GitLab #${input.iid}`;
  const meta = buildGitLabIssueMeta(repoPath, input, labels, parsedPriority);
  const pageHtml = renderIssuePageHtml({
    repoPath,
    iid: input.iid,
    description: input.description,
    webUrl: input.webUrl,
    labels,
  });

  const existing = await deps.findIssueLink(acc, repoPath, input.iid);

  if (existing && !existing.deleted) {
    const existingModule = typeof existing.data.module === 'string' ? existing.data.module.trim() : '';
    const nextData: Record<string, unknown> = {
      _dev: true,
      // Приоритет и severity пишем ТОЛЬКО когда соответствующая метка явно задана в GitLab:
      // отсутствие метки не выдумывает приоритет и не затирает ручной разбор в ERP.
      ...(effectivePriority != null ? { priority: effectivePriority } : {}),
      ...(taskSeverity ? { severity: taskSeverity } : {}),
      ...(parsedArea ? { area: parsedArea, ...(!existingModule ? { module: parsedArea } : {}) } : {}),
    };

    // Страницу задачи проверяем до записи _gitlabIssue, чтобы сохранить или обновить pageSyncedHash (#583).
    const pageEditedInErp = input.descriptionChanged === true
      ? await deps.isTaskPageEditedInErp(existing.recordId, actorId)
      : null;

    // Заголовок обновляем только при явном changes.title из вебхука GitLab (#325):
    // правка меток/статуса/backfill не должна перетирать заголовок, отредактированный в ERP.
    // Метки тоже заменяют весь _gitlabIssue. Сверяем срок и его версию под
    // блокировкой даже для них. При гонке заново решаем, конфликт это или повтор.
    let snapshot = existing;
    for (let attempt = 0; ; attempt++) {
      const deadline = await reconcileDeadline(input, snapshot, deps);
      const issue = snapshot.data._gitlabIssue as Record<string, unknown> | undefined;
      // pageSyncedHash обновляется атомарно внутри saveTaskPage после фактической записи страницы,
      // чтобы сбой saveTaskPage не опережал содержимое record_pages и не блокировал ретрай.
      const prevPageSyncedHash = typeof issue?.pageSyncedHash === 'string' ? issue.pageSyncedHash : undefined;
      const nextMeta = {
        ...meta,
        ...(prevPageSyncedHash ? { pageSyncedHash: prevPageSyncedHash } : {}),
        ...(deadline.state ? { deadline: deadline.state } : {}),
      };
      try {
        await deps.updateTaskRecord(existing.recordId, {
          ...(input.titleChanged === true ? { title } : {}),
          data: { ...nextData, _gitlabIssue: nextMeta },
          expectedDueAt: snapshot.dueAt ?? null,
          expectedGitLabDeadline: issue?.deadline ?? null,
          ...(deadline.dueAt !== undefined ? { dueAt: deadline.dueAt } : {}),
        });
        break;
      } catch (error) {
        if (attempt >= 2 || (error as { code?: string })?.code !== 'record_due_changed') throw error;
        const fresh = await deps.findIssueLink(acc, repoPath, input.iid);
        if (!fresh || fresh.deleted || fresh.recordId !== existing.recordId) throw error;
        snapshot = fresh;
      }
    }
    // Страницу задачи трогаем только при явном changes.description из вебхука GitLab (#325).
    // Если описание уже правили в ERP после импорта — сохраняем правки ERP и пишем заметку в ленту.
    if (input.descriptionChanged === true) {
      if (pageEditedInErp) {
        const ref = input.webUrl?.trim() || `${repoPath}#${input.iid}`;
        await deps.addTaskComment(
          existing.recordId,
          `Описание issue в GitLab изменено — проверьте отличия: ${ref}`,
          actorId,
        );
      } else {
        await deps.saveTaskPage(existing.recordId, pageHtml, actorId);
      }
    }
    await deps.touchIssueLink(acc, repoPath, input.iid, {
      issueId: input.issueId ?? null,
      webUrl: input.webUrl ?? null,
    });

    let statusTo: string | null = null;
    if (action === 'close' && existing.statusKey !== 'done' && existing.statusKey !== 'cancelled') {
      await deps.setTaskStatus(existing.recordId, 'done', actorId, { system: true, silent });
      statusTo = 'done';
    } else if (action === 'reopen' && (existing.statusKey === 'done' || existing.statusKey === 'cancelled')) {
      await deps.setTaskStatus(existing.recordId, 'new', actorId, { system: true, silent });
      statusTo = 'new';
    }

    // Смена срока, меток или чужая правка не считаются ответом автора (#354).
    let wokeFromSnooze = false;
    if (input.byIssueAuthor && (action === 'reopen' || (action === 'update' && input.descriptionChanged))) {
      wokeFromSnooze = await deps.wakeSnoozedOnAuthorReply(acc, existing.recordId);
    }

    let duplicateOf: number | null = null;
    if (opts.duplicateOfRecordId != null) {
      const originalId = await deps.resolveOriginal(opts.duplicateOfRecordId);
      if (originalId !== existing.recordId) {
        await deps.linkDuplicate(existing.recordId, originalId);
        duplicateOf = originalId;
      }
    }

    return {
      outcome: 'updated',
      recordId: existing.recordId,
      created: false,
      statusTo,
      priority: effectivePriority,
      severity: parsedSeverity?.severity ?? null,
      area: parsedArea,
      wokeFromSnooze,
      duplicateOf,
    };
  }

  const deadline = await reconcileDeadline(input, null, deps);
  const createMeta: Record<string, unknown> = {
    ...meta,
    pageSyncedHash: hashIssuePageHtml(pageHtml),
    ...(deadline.state ? { deadline: deadline.state } : {}),
  };
  const initialStatusKey = action === 'close' || (input.state ?? '').toLowerCase() === 'closed' ? 'done' : 'new';
  const sourceTag = opts.sourceTag?.trim() || null;
  const createData: Record<string, unknown> = {
    _dev: true,
    _gitlabIssue: createMeta,
    ...(effectivePriority != null ? { priority: effectivePriority } : {}),
    ...(taskSeverity ? { severity: taskSeverity } : {}),
    ...(parsedArea ? { area: parsedArea, module: parsedArea } : {}),
    ...(sourceTag ? { _sourceTag: sourceTag } : {}),
  };

  const created = await deps.createTaskRecord(
    {
      objectTypeKey: 'task',
      title,
      statusKey: initialStatusKey,
      ...(opts.projectId != null ? { projectId: opts.projectId } : {}),
      ...(deadline.dueAt ? { dueAt: deadline.dueAt } : {}),
      data: createData,
    },
    actorId,
    silent,
  );

  await deps.saveTaskPage(created.id, pageHtml, actorId);

  let recordId = created.id;
  if (existing?.deleted) {
    await deps.rebindIssueLink(acc, {
      repoPath,
      issueIid: input.iid,
      issueId: input.issueId ?? null,
      recordId: created.id,
      webUrl: input.webUrl ?? null,
      sourceTag,
    });
  } else {
    const inserted = await deps.insertIssueLink(acc, {
      repoPath,
      issueIid: input.iid,
      issueId: input.issueId ?? null,
      recordId: created.id,
      webUrl: input.webUrl ?? null,
      sourceTag,
    });
    if (!inserted.inserted) {
      // Параллельная повторная доставка успела вставить связку первой — убираем лишний дубль.
      await deps.softDeleteOrphanRecord(acc, created.id);
      lg.info({ repoPath, iid: input.iid, winnerRecordId: inserted.winnerRecordId, orphanId: created.id },
        'повторная доставка issue дедуплицирована по git_issue_links');
      return {
        outcome: 'updated',
        reason: 'race_dedup',
        recordId: inserted.winnerRecordId,
        created: false,
        statusTo: null,
        priority: effectivePriority,
        severity: parsedSeverity?.severity ?? null,
        area: parsedArea,
        duplicateOf: null,
      };
    }
    recordId = inserted.winnerRecordId;
  }

  let assignedDutyUserId: number | null = null;
  if (!silent && initialStatusKey !== 'done') {
    await deps.ensureIntakeOpen(acc, recordId);
    assignedDutyUserId = await deps.assignNextDuty(acc, recordId, opts.projectId ?? null);
  }

  let duplicateOf: number | null = null;
  if (opts.duplicateOfRecordId != null) {
    const originalId = await deps.resolveOriginal(opts.duplicateOfRecordId);
    if (originalId !== recordId) {
      await deps.linkDuplicate(recordId, originalId);
      duplicateOf = originalId;
    }
  }

  return {
    outcome: 'created',
    recordId,
    created: true,
    statusTo: initialStatusKey,
    priority: effectivePriority,
    severity: parsedSeverity?.severity ?? null,
    area: parsedArea,
    assignedDutyUserId,
    duplicateOf,
  };
}

/** Обработчик события вебхука `object_kind: 'issue'` из `git/dispatch.ts`. */
export async function handleIssueEvent(
  ev: GitlabIssueEvent,
  ctx: GitEventContext = { repo: null, eventId: null },
): Promise<SyncGitLabIssueResult> {
  const normalized = normalizeIssueEvent(ev, ctx);
  if (!normalized) {
    return {
      outcome: 'ignored',
      reason: 'invalid_payload',
      recordId: null,
      created: false,
      statusTo: null,
      priority: null,
      duplicateOf: null,
    };
  }
  // Репозиторий привязан к проекту на вкладке «Код» — новая задача сразу в этом проекте (GitLab #372).
  const acc = await accountId();
  const projectId = await projectForRepo(acc, normalized.repoPath).catch(() => null);
  const result = await syncGitLabIssue(normalized, projectId != null ? { projectId } : {});
  // Задача появилась в ERP раньше, чем репозиторий привязали к проекту: отдаём её проекту сейчас.
  if (projectId != null && result.recordId != null && !result.created) {
    await adoptRecordIntoProject(acc, result.recordId, projectId)
      .catch((e) => lg.warn({ err: e, recordId: result.recordId, projectId }, 'gitlab issue: не удалось отдать задачу проекту'));
  }
  return result;
}
