// Пайплайны GitLab (git_pipelines, миграция 0243; GitLab #164).
//
// Пайплайн статус задачи не меняет — он флаг: красный пайплайн виден на
// карточке доски и в панели «Разработка», без захода в GitLab.
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { buildGitUrl, type GitProvider } from './urls.js';

/** Конечные состояния: без номеров событий «running» поверх них не принимаем. */
const FINAL = new Set(['success', 'failed', 'canceled', 'skipped']);

export interface PipelineAttrs {
  id: number;
  ref: string;
  sha: string;
  status: string;
  source: string;
  mrIid: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

const ts = (v: string | null): string | null => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** Записать состояние пайплайна. Запоздавшее «идёт» поверх «упал/прошёл» не ложится. */
export async function recordPipeline(
  repoId: number, p: PipelineAttrs, eventId: number | null,
): Promise<{ becameFailed: boolean }> {
  const acc = await accountId();
  const sha = p.sha.toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return { becameFailed: false };
  return tx(async (c) => {
    // Сериализуем параллельные вебхуки одного пайплайна, чтобы переход в failed
    // и отправка pipeline_failed происходили строго один раз (#431).
    await c.query(
      'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
      [`git_pipeline:${acc}:${repoId}`, String(p.id)],
    );
    const prevStatus = (await c.query<{ status: string }>(
      'SELECT status FROM git_pipelines WHERE account_id = $1 AND repo_id = $2 AND external_id = $3',
      [acc, repoId, p.id],
    )).rows[0]?.status ?? null;
    const res = await c.query<{ status: string }>(
      `INSERT INTO git_pipelines (account_id, repo_id, external_id, ref, sha, status, source, mr_iid, started_at, finished_at, event_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (repo_id, external_id) DO UPDATE
         SET status = EXCLUDED.status, finished_at = COALESCE(EXCLUDED.finished_at, git_pipelines.finished_at),
             started_at = COALESCE(git_pipelines.started_at, EXCLUDED.started_at),
             mr_iid = COALESCE(EXCLUDED.mr_iid, git_pipelines.mr_iid),
             event_id = EXCLUDED.event_id, updated_at = now()
         -- Порядок — по журналу: перезапуск того же пайплайна (failed → running →
         -- success) идёт под тем же номером и должен проходить. Без номеров
         -- событий — запасное правило: «идёт» поверх итога не ложится.
         WHERE CASE WHEN git_pipelines.event_id IS NOT NULL AND EXCLUDED.event_id IS NOT NULL
                    THEN EXCLUDED.event_id >= git_pipelines.event_id
                    ELSE NOT (git_pipelines.status = ANY($12::text[]) AND NOT (EXCLUDED.status = ANY($12::text[]))) END
       RETURNING status`,
      [acc, repoId, p.id, p.ref.slice(0, 250), sha, p.status.slice(0, 40), p.source.slice(0, 60), p.mrIid,
        ts(p.startedAt), ts(p.finishedAt), eventId, [...FINAL]]);
    const appliedStatus = res.rows[0]?.status ?? null;
    return { becameFailed: appliedStatus === 'failed' && prevStatus !== 'failed' };
  });
}

export interface PipelineView {
  id: number;
  status: string;
  ref: string;
  sha: string;
  url: string;
  at: string;
}

interface Row {
  record_id: string;
  external_id: string;
  status: string;
  ref: string;
  sha: string;
  at: Date;
  provider: GitProvider;
  base_url: string;
  project_path: string;
}

/**
 * Последний пайплайн каждой записи: по хешу её коммитов (префикс), по номеру
 * или последнему коммиту её MR, по её ветке. Одним запросом на всю доску.
 */
export async function latestPipelines(recordIds: readonly number[]): Promise<Map<number, PipelineView>> {
  const out = new Map<number, PipelineView>();
  if (!recordIds.length) return out;
  const acc = await accountId();
  const { rows } = await pool.query<Row>(
    `SELECT DISTINCT ON (l.record_id) l.record_id, p.external_id, p.status, p.ref, p.sha,
            COALESCE(p.finished_at, p.updated_at) AS at, r.provider, r.base_url, r.project_path
       FROM git_links l
       JOIN git_pipelines p ON p.repo_id = l.repo_id AND (
              (l.kind = 'commit' AND left(p.sha, length(l.ref)) = l.ref)
           OR (l.kind = 'mr' AND (p.mr_iid::text = l.ref OR p.sha = l.head_sha))
           OR (l.kind = 'branch' AND p.ref = l.ref))
       JOIN git_repos r ON r.id = p.repo_id
      WHERE l.account_id = $1 AND l.record_id = ANY($2::bigint[])
      ORDER BY l.record_id, p.external_id DESC`,
    [acc, [...recordIds]]);
  for (const r of rows) {
    out.set(Number(r.record_id), {
      id: Number(r.external_id), status: r.status, ref: r.ref, sha: r.sha.slice(0, 10),
      url: buildGitUrl({ provider: r.provider, baseUrl: r.base_url, projectPath: r.project_path }, 'pipeline', String(r.external_id)),
      at: r.at.toISOString(),
    });
  }
  return out;
}
