// Экран «Код и выкладка» проекта (GitLab #394): где сейчас код и какая задача за ним стоит.
//
// Пять шагов: ветки → ревью → сборка → этапы схемы выкладки. Этапы берутся из схемы
// проекта или его продукта (deploySchemeFor), своих здесь нет. Ветки и MR без задачи видны только по
// журналу событий — правила восстановления и видимости в code-path-rules.ts.
//
// Число запросов постоянное: ни одного на ветку, MR или задачу. Журнал читаем не
// глубже JOURNAL_LIMIT последних событий каждого вида — сколько захвачено, видно в journalSince.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { stageOf } from '../git/deployments.js';
import { buildGitUrl, type GitProvider, type RepoLocation } from '../git/urls.js';
import type { MrState } from '../git/links.js';
import { RECORD_OPEN_SQL } from '../record-open.js';
import { recordReadScopeSql, rightsOfViewer, type Viewer } from '../records.js';
import {
  averageHours, codeAccess, currentMrs, isActiveBuild, isLostBuild, liveBranches, refKey, shasAfter, withRollbacks,
  type BranchState, type DeployRow, type DeployView, type MrRow, type MrView, type PushRow,
} from './code-path-rules.js';
import { deploySchemeFor } from './deploy-scheme.js';
import { stageBranches, stageIndexByEnvironment, targetFor, type DeployScheme, type StageKind } from './deploy-scheme-rules.js';
import type { ProductRef } from './products.js';
import { assertProjectAccess, readScopeForRecords } from './project-access.js';

/** Сколько последних событий каждого вида читаем из журнала. */
export const JOURNAL_LIMIT = 5000;
/** Больше строк в одном списке экран не получает; сколько всего — в total. */
export const ROWS_LIMIT = 200;
const DEPLOYS_PER_ENV = 500;
const DEPLOYS_LIMIT = 3000;
const HISTORY_LIMIT = 50;
const STATS_DAYS = 30;

export interface CodeTask {
  id: number;
  title: string;
  /** Ключ задач её проекта; null — общий AVA. */
  taskKey: string | null;
  statusKey: string | null;
  statusName: string | null;
  open: boolean;
  /** Сколько открытых задач её блокирует. */
  blockers: number;
}

interface CodeRow {
  repoId: number;
  url: string;
  /** Номера задач из tasks; пусто вместе с orphan — код без задачи. */
  taskIds: number[];
  orphan: boolean;
  author: string | null;
  /** Последний коммит: им существующая кнопка «+ коммит» привязывает код к задаче. */
  head: { url: string; title: string } | null;
}
export interface CodeBranch extends CodeRow {
  name: string;
  commits: number;
  moreCommits: boolean;
  since: string;
  lastPushAt: string;
}
export interface CodeMr extends CodeRow {
  iid: number;
  title: string;
  state: MrState;
  source: string;
  target: string;
  reviewers: readonly string[];
  since: string;
  /** Слияние ветки этапа: выпуск, своей задачи у него не бывает. */
  release: boolean;
  build: { status: string; url: string } | null;
}
export interface CodeBuild {
  id: number;
  repoId: number;
  url: string;
  ref: string;
  mrIid: number | null;
  status: string;
  since: string;
  /** Событие об итоге не пришло: в очередь не считаем. */
  lost: boolean;
  jobs: Array<{ name: string; status: string; runner: string | null }>;
  taskIds: number[];
  orphan: boolean;
}
export interface CodeDeployment {
  id: number;
  repoId: number;
  environment: string;
  stageId: number | null;
  status: string;
  ref: string;
  sha: string;
  url: string;
  at: string;
  rollback: boolean;
  taskIds: number[];
}
export interface CodeStageTarget {
  repoId: number;
  branch: string;
  environment: string;
  /** Что сейчас стоит; null — удачных выкладок ещё не было. */
  current: CodeDeployment | null;
  /** Выкладка после current: идёт или не прошла. */
  latest: CodeDeployment | null;
}
export interface CodeStage {
  id: number;
  name: string;
  kind: StageKind;
  targets: CodeStageTarget[];
  /** Задачи, чей код стоит здесь и дальше ещё не уехал. У последнего этапа пусто: там история. */
  tasks: Array<{ id: number; at: string }>;
  tasksTotal: number;
  /** Влито в ветку этапа, но не выложено; null — неизвестно: выкладок не было или журнал их не застал. */
  waiting: { total: number; items: CodeMr[] } | null;
}
export interface CodeList<T> { total: number; items: T[] }

export interface CodePath {
  projectId: number;
  name: string;
  taskKey: string | null;
  codeMode: 'gitlab' | 'external' | 'none' | null;
  externalUrl: string;
  repos: Array<{ id: number; name: string; url: string; defaultBranch: string | null }>;
  scheme: 'none' | 'off' | 'on';
  /** Продукт, чья схема показана; null — схема своя или показать нечего. О закрытом продукте ответ молчит (GitLab #386). */
  schemeProduct: ProductRef | null;
  /** Вправе менять проект: видит код без задачи и правит схему. */
  canManage: boolean;
  tasks: CodeTask[];
  branches: CodeList<CodeBranch>;
  mrs: CodeList<CodeMr>;
  builds: CodeList<CodeBuild>;
  stages: CodeStage[];
  /** null — смотрит внешний участник: история и связь с GitLab ему не отдаются. */
  history: CodeList<CodeDeployment> | null;
  stats: { days: number; deployments: number; rollbacks: number; failed: number; reviewHours: number | null; toProdHours: number | null } | null;
  link: {
    lastEventAt: string | null;
    /** Ждут разбора и не разобраны после всех попыток; только тем, кто ведёт проект. */
    pending: number | null;
    failed: number | null;
    /** Задан ли доступ ERP к API GitLab: без него ERP не закрывает issue сама. */
    apiToken: boolean | null;
  } | null;
  /** Журнал длиннее, чем мы читаем: с какого времени он захвачен. null — захвачен весь. */
  journalSince: string | null;
}

interface Repo extends RepoLocation { id: number; name: string; defaultBranch: string | null }

async function readHead(acc: number, projectId: number): Promise<Pick<CodePath, 'name' | 'taskKey' | 'codeMode' | 'externalUrl'>> {
  const { rows } = await pool.query<{ title: string; task_key: string | null; code_mode: CodePath['codeMode']; external_url: string | null }>(
    `SELECT r.title, pc.task_key, pc.code_mode, pc.external_url
       FROM records r LEFT JOIN project_code pc ON pc.project_id = r.id AND pc.account_id = r.account_id
      WHERE r.id = $2 AND r.account_id = $1`, [acc, projectId]);
  const r = rows[0];
  return { name: r?.title ?? '', taskKey: r?.task_key ?? null, codeMode: r?.code_mode ?? null, externalUrl: r?.external_url ?? '' };
}

async function readRepos(acc: number, projectId: number): Promise<Repo[]> {
  const { rows } = await pool.query<{
    id: string; title: string; provider: GitProvider; base_url: string; project_path: string; default_branch: string | null;
  }>(
    `SELECT g.id, g.title, g.provider, g.base_url, g.project_path, g.default_branch
       FROM project_repos pr JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = $1
      WHERE pr.project_id = $2 AND pr.account_id = $1
      ORDER BY g.is_primary DESC, lower(g.project_path)`, [acc, projectId]);
  return rows.map((r) => ({
    id: Number(r.id), name: r.title || r.project_path, provider: r.provider, baseUrl: r.base_url, projectPath: r.project_path,
    defaultBranch: r.default_branch,
  }));
}

/**
 * Репозитории, которые отнесены ещё и к закрытому для человека проекту. Менять свой
 * проект вправе почти любой его участник, и отметить в нём можно любой репозиторий
 * аккаунта: без этой проверки так открылись бы ветки чужого закрытого проекта.
 */
async function reposOfClosedProjects(acc: number, repoIds: number[], viewer: Viewer): Promise<Set<number>> {
  const { rows } = await pool.query<{ repo_id: string; project_id: string }>(
    'SELECT repo_id, project_id FROM project_repos WHERE account_id = $1 AND repo_id = ANY($2::bigint[])', [acc, repoIds]);
  const ids = [...new Set(rows.map((r) => Number(r.project_id)))];
  const params: unknown[] = [acc, ids];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, ids));
  const open = new Set((await pool.query<{ id: string }>(
    `SELECT r.id FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) ${scope}`, params)).rows.map((r) => Number(r.id)));
  return new Set(rows.filter((r) => !open.has(Number(r.project_id))).map((r) => Number(r.repo_id)));
}

/** Последние события вида. Тело распаковывает вызывающий — один раз на строку (jsonb_to_record). */
const JOURNAL_SQL = `(SELECT id, repo_id, payload, received_at FROM git_events
   WHERE account_id = $1 AND repo_id = ANY($2::bigint[]) AND event_kind = $3
   ORDER BY id DESC LIMIT $4) e`;

async function readPushes(acc: number, repoIds: number[]): Promise<PushRow[]> {
  const { rows } = await pool.query<{
    id: string; repo_id: string; ref: string | null; before: string | null; after: string | null; user_name: string | null;
    head_title: string | null; total: string | null; shas: string[]; received_at: Date;
  }>(
    `SELECT e.id, e.repo_id, p.ref, p.before, p.after, p.user_name, p.total_commits_count AS total, e.received_at,
            c.list->-1->>'title' AS head_title,
            ARRAY(SELECT x->>'id' FROM jsonb_array_elements(c.list) x WHERE x->>'id' IS NOT NULL) AS shas
       FROM ${JOURNAL_SQL}
      CROSS JOIN LATERAL jsonb_to_record(e.payload)
        AS p(ref text, before text, after text, user_name text, total_commits_count text, commits jsonb)
      CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(p.commits) = 'array' THEN p.commits ELSE '[]'::jsonb END AS list) c`,
    [acc, repoIds, 'push', JOURNAL_LIMIT]);
  const PREFIX = 'refs/heads/';
  return rows.flatMap((r) => (r.ref?.startsWith(PREFIX) ? [{
    id: Number(r.id), repoId: Number(r.repo_id), branch: r.ref.slice(PREFIX.length), before: r.before, after: r.after,
    userName: r.user_name, headTitle: r.head_title, total: r.total == null ? null : Number(r.total), shas: r.shas, at: r.received_at,
  }] : []));
}

async function readMrs(acc: number, repoIds: number[]): Promise<MrRow[]> {
  const { rows } = await pool.query<{
    id: string; repo_id: string; received_at: Date; iid: string | null; title: string | null; state: string | null; action: string | null;
    draft: boolean; source: string | null; target: string | null; merge_sha: string | null; squash_sha: string | null;
    head_sha: string | null; head_title: string | null; created_at: string | null; updated_at: string | null;
    user_name: string | null; reviewers: string[];
  }>(
    `SELECT e.id, e.repo_id, e.received_at, a.iid, a.title, a.state, a.action,
            COALESCE(a.draft, a.work_in_progress, false) AS draft, a.source_branch AS source, a.target_branch AS target,
            a.merge_commit_sha AS merge_sha, a.squash_commit_sha AS squash_sha,
            a.last_commit->>'id' AS head_sha, a.last_commit->>'title' AS head_title, a.created_at, a.updated_at,
            p."user"->>'name' AS user_name,
            ARRAY(SELECT x->>'name' FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(p.reviewers) = 'array' THEN p.reviewers ELSE '[]'::jsonb END) x WHERE x->>'name' IS NOT NULL) AS reviewers
       FROM ${JOURNAL_SQL}
      CROSS JOIN LATERAL jsonb_to_record(e.payload) AS p(object_attributes jsonb, "user" jsonb, reviewers jsonb)
      CROSS JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(p.object_attributes) = 'object' THEN p.object_attributes ELSE '{}'::jsonb END)
        AS a(iid text, title text, state text, action text, draft boolean, work_in_progress boolean, source_branch text, target_branch text,
             merge_commit_sha text, squash_commit_sha text, last_commit jsonb, created_at text, updated_at text)`,
    [acc, repoIds, 'merge_request', JOURNAL_LIMIT]);
  return rows.flatMap((r) => (r.iid && /^\d+$/.test(r.iid) ? [{
    id: Number(r.id), repoId: Number(r.repo_id), iid: Number(r.iid), title: r.title, state: r.state, action: r.action, draft: r.draft,
    source: r.source, target: r.target, mergeSha: r.merge_sha, squashSha: r.squash_sha, headSha: r.head_sha, headTitle: r.head_title,
    createdAt: r.created_at, updatedAt: r.updated_at, userName: r.user_name, reviewers: r.reviewers, at: r.received_at,
  }] : []));
}

interface PipelineRow { id: number; repoId: number; ref: string; sha: string; status: string; mrIid: number | null; since: Date }

/** Последняя сборка каждого MR и каждой ветки. */
async function readPipelines(acc: number, repoIds: number[]): Promise<PipelineRow[]> {
  const { rows } = await pool.query<{
    external_id: string; repo_id: string; ref: string; sha: string; status: string; mr_iid: number | null; since: Date;
  }>(
    `SELECT DISTINCT ON (repo_id, mr_iid, CASE WHEN mr_iid IS NULL THEN ref END)
            external_id, repo_id, ref, sha, status, mr_iid,
            -- Идёт или ждёт — с создания; кончилась — когда кончилась. started_at хранит время создания.
            CASE WHEN finished_at IS NULL THEN COALESCE(started_at, created_at) ELSE finished_at END AS since
       FROM git_pipelines
      WHERE account_id = $1 AND repo_id = ANY($2::bigint[])
      ORDER BY repo_id, mr_iid, CASE WHEN mr_iid IS NULL THEN ref END, external_id DESC`, [acc, repoIds]);
  return rows.map((r) => ({
    id: Number(r.external_id), repoId: Number(r.repo_id), ref: r.ref, sha: r.sha, status: r.status,
    mrIid: r.mr_iid == null ? null : Number(r.mr_iid), since: r.since,
  }));
}

/** Задания идущих сборок за сутки: в событии задания GitLab называет раннер. */
async function readJobs(acc: number, repoIds: number[]): Promise<Map<string, CodeBuild['jobs']>> {
  const { rows } = await pool.query<{ repo_id: string; pipeline_id: string | null; name: string | null; status: string | null; runner: string | null }>(
    `SELECT DISTINCT ON (e.repo_id, p.build_id) e.repo_id, p.pipeline_id, p.build_name AS name, p.build_status AS status,
            p.runner->>'description' AS runner
       FROM git_events e
      CROSS JOIN LATERAL jsonb_to_record(e.payload)
        AS p(build_id text, pipeline_id text, build_name text, build_status text, runner jsonb)
      WHERE e.account_id = $1 AND e.repo_id = ANY($2::bigint[]) AND e.event_kind = 'build'
        AND e.received_at > now() - interval '1 day'
      ORDER BY e.repo_id, p.build_id, e.id DESC`, [acc, repoIds]);
  const out = new Map<string, CodeBuild['jobs']>();
  for (const r of rows) {
    if (!r.pipeline_id || !r.name || !r.status || !isActiveBuild(r.status) || r.status === 'created') continue;
    const key = refKey(Number(r.repo_id), r.pipeline_id);
    out.set(key, [...(out.get(key) ?? []), { name: r.name, status: r.status, runner: r.runner }]);
  }
  return out;
}

interface EnvTarget { repoId: number; environment: string; stage: number }

async function readDeployments(acc: number, repoIds: number[], envs: readonly EnvTarget[]): Promise<DeployRow[]> {
  const { rows } = await pool.query<{
    id: string; repo_id: string; environment: string; tier: string; status: string; sha: string; ref: string;
    push_event_id: string | null; at: Date;
  }>(
    `SELECT * FROM (
       SELECT id, repo_id, environment, tier, status, sha, ref, push_event_id, COALESCE(status_changed_at, created_at) AS at,
              row_number() OVER (PARTITION BY repo_id, environment ORDER BY COALESCE(status_changed_at, created_at) DESC, id DESC) AS n
         FROM git_deployments WHERE account_id = $1 AND repo_id = ANY($2::bigint[])) d
      WHERE d.n <= ${DEPLOYS_PER_ENV}
      -- Окружения схемы — первыми: сотни временных окружений их не вытеснят.
      ORDER BY EXISTS (SELECT 1 FROM unnest($3::bigint[], $4::text[]) AS t(repo_id, env)
                        WHERE t.repo_id = d.repo_id AND t.env = lower(d.environment)) DESC, d.at DESC
      LIMIT ${DEPLOYS_LIMIT}`,
    [acc, repoIds, envs.map((e) => e.repoId), envs.map((e) => e.environment)]);
  return rows.map((r) => ({
    id: Number(r.id), repoId: Number(r.repo_id), environment: r.environment, tier: r.tier, status: r.status, sha: r.sha, ref: r.ref,
    pushEventId: r.push_event_id == null ? null : Number(r.push_event_id), at: r.at,
  }));
}

interface LinkIndex {
  branches: Map<string, number[]>;
  mrs: Map<string, number[]>;
  /** По семи первым знакам хеша: связь могла сохранить короткий. */
  commits: Map<string, Array<{ ref: string; recordId: number }>>;
}

/** refs и iids — ветки и MR сборок и выкладок: их самих в журнале может уже не быть. */
async function readLinks(
  acc: number, repoIds: number[], branches: readonly BranchState[], mrs: readonly MrView[], refs: readonly string[], iids: readonly number[],
): Promise<LinkIndex> {
  const shas = new Set<string>();
  for (const b of branches) for (const s of [...b.ownShas, b.headSha]) shas.add(s.slice(0, 7));
  for (const m of mrs) for (const s of m.landedShas) shas.add(s.slice(0, 7));
  const { rows } = await pool.query<{ record_id: string; repo_id: string; kind: 'branch' | 'mr' | 'commit'; ref: string }>(
    `SELECT record_id, repo_id, kind, ref FROM git_links
      WHERE account_id = $1 AND repo_id = ANY($2::bigint[])
        AND ((kind = 'branch' AND ref = ANY($3::text[])) OR (kind = 'mr' AND ref = ANY($4::text[]))
          OR (kind = 'commit' AND left(ref, 7) = ANY($5::text[])))`,
    [acc, repoIds, [...new Set([...branches.map((b) => b.name), ...mrs.map((m) => m.source), ...refs])],
      [...new Set([...mrs.map((m) => m.iid), ...iids].map(String))], [...shas]]);
  const out: LinkIndex = { branches: new Map(), mrs: new Map(), commits: new Map() };
  const add = <T>(map: Map<string, T[]>, key: string, value: T): void => {
    const list = map.get(key);
    if (list) list.push(value); else map.set(key, [value]);
  };
  for (const r of rows) {
    const repoId = Number(r.repo_id);
    const recordId = Number(r.record_id);
    if (r.kind === 'commit') add(out.commits, refKey(repoId, r.ref.slice(0, 7)), { ref: r.ref, recordId });
    else add(r.kind === 'mr' ? out.mrs : out.branches, refKey(repoId, r.ref), recordId);
  }
  return out;
}

/** stage — этап, на котором код задачи ждёт следующего; null — дальше уже уехал или строка нужна только истории. */
interface DeliveryRow { recordId: number; repoId: number; stage: number | null; at: Date | null; deploymentId: number | null; failedId: number | null }

/** Задачи на этапах, дальше которых их код ещё не уехал, и задачи выкладок из истории. */
async function readDeliveries(acc: number, envs: readonly EnvTarget[], last: number, deploymentIds: number[], repoIds: number[]): Promise<DeliveryRow[]> {
  const { rows } = await pool.query<{
    record_id: string; repo_id: string; stage: number | null; deployed_at: Date | null; deployment_id: string | null; failed_deployment_id: string | null;
  }>(
    `WITH env AS (SELECT * FROM unnest($2::bigint[], $3::text[], $4::int[]) AS t(repo_id, name, stage)),
          cur AS (
            SELECT DISTINCT ON (repo_id, environment) repo_id, environment, push_event_id FROM git_deployments
             WHERE account_id = $1 AND repo_id = ANY($7::bigint[]) AND status = 'success'
             ORDER BY repo_id, environment, COALESCE(status_changed_at, created_at) DESC, id DESC),
          d AS (
            SELECT d.record_id, d.repo_id, env.stage, d.deployed_at, d.deployment_id, d.failed_deployment_id, d.link_ids,
                   -- Вернули версию старее: кода задачи на окружении уже нет.
                   d.deployed_at IS NOT NULL AND COALESCE(cur.push_event_id >= d.push_event_id, true) AS here
              FROM git_record_deliveries d
              LEFT JOIN env ON env.repo_id = d.repo_id AND env.name = lower(d.environment)
              LEFT JOIN cur ON cur.repo_id = d.repo_id AND cur.environment = d.environment
             WHERE d.account_id = $1 AND d.repo_id = ANY($7::bigint[]))
     SELECT w.record_id, w.repo_id, CASE WHEN w.waits THEN w.stage END AS stage, w.deployed_at, w.deployment_id, w.failed_deployment_id
       FROM (
         SELECT d.*, d.here AND d.stage < $5 AND NOT EXISTS (
                  SELECT 1 FROM d far
                   WHERE far.record_id = d.record_id AND far.repo_id = d.repo_id AND far.stage > d.stage AND far.here
                     -- Состав кода известен — сверяем его, иначе верим времени: правку после прода снова ждут на тесте.
                     AND CASE WHEN far.link_ids IS NOT NULL AND d.link_ids IS NOT NULL THEN far.link_ids @> d.link_ids
                              ELSE far.deployed_at >= d.deployed_at END) AS waits
           FROM d) w
      WHERE w.waits OR w.deployment_id = ANY($6::bigint[]) OR w.failed_deployment_id = ANY($6::bigint[])`,
    [acc, envs.map((e) => e.repoId), envs.map((e) => e.environment), envs.map((e) => e.stage), last, deploymentIds, repoIds]);
  return rows.map((r) => ({
    recordId: Number(r.record_id), repoId: Number(r.repo_id), stage: r.stage, at: r.deployed_at,
    deploymentId: r.deployment_id == null ? null : Number(r.deployment_id),
    failedId: r.failed_deployment_id == null ? null : Number(r.failed_deployment_id),
  }));
}

interface BlockPair { taskId: number; otherId: number }

/** Что держит задачи: «блокирует» от соседа или «зависит» от него. Видимость соседа проверяет readTasks. */
async function readBlockPairs(ids: number[]): Promise<BlockPair[]> {
  const { rows } = await pool.query<{ task_id: string; other_id: string }>(
    `SELECT l.to_id AS task_id, l.from_id AS other_id FROM record_links l WHERE l.to_id = ANY($1::bigint[]) AND l.kind = 'blocks'
     UNION
     SELECT l.from_id, l.to_id FROM record_links l WHERE l.from_id = ANY($1::bigint[]) AND l.kind = 'depends'`, [ids]);
  return rows.map((r) => ({ taskId: Number(r.task_id), otherId: Number(r.other_id) }));
}

/** Из задач, к которым привязан код, — те, что открыты смотрящему. Блокеры считаем тоже только открытые ему, как доска. */
async function readTasks(acc: number, ids: number[], viewer: Viewer): Promise<Map<number, CodeTask>> {
  if (!ids.length) return new Map();
  const pairs = await readBlockPairs(ids);
  // Права проверяем один раз на задачи вместе с блокерами, а считаем по парам уже здесь (замер — dev-code-path.test.ts).
  const all = [...new Set([...ids, ...pairs.map((p) => p.otherId)])];
  const params: unknown[] = [acc, all];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, all));
  const { rows } = await pool.query<{
    id: string; title: string; task_key: string | null; status_key: string | null; status_name: string | null; open: boolean;
  }>(
    `WITH task AS MATERIALIZED (
       SELECT r.id, r.title, r.status_id, r.data, r.project_id, r.object_type_id, r.account_id
         FROM records r WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}
     )
     SELECT r.id, r.title, s.key AS status_key, s.name AS status_name, ${RECORD_OPEN_SQL} AS open, pc.task_key
       FROM task r
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN LATERAL (
         SELECT b.project_id FROM record_locations l JOIN boards b ON b.id = l.board_id AND b.account_id = $1
          WHERE l.record_id = r.id AND l.account_id = $1 AND b.project_id IS NOT NULL
          ORDER BY l.is_primary DESC, l.board_id LIMIT 1) loc ON r.project_id IS NULL
       LEFT JOIN project_code pc ON pc.project_id = COALESCE(r.project_id, loc.project_id) AND pc.account_id = $1`,
    params);
  const open = new Set(rows.filter((r) => r.open).map((r) => Number(r.id)));
  const blockers = new Map<number, number>();
  for (const p of pairs) if (open.has(p.otherId)) blockers.set(p.taskId, (blockers.get(p.taskId) ?? 0) + 1);
  // Блокер без своего кода в ответ не идёт: он нужен только для счёта.
  const asked = new Set(ids);
  return new Map(rows.filter((r) => asked.has(Number(r.id))).map((r) => [Number(r.id), {
    id: Number(r.id), title: r.title, taskKey: r.task_key, statusKey: r.status_key, statusName: r.status_name,
    open: r.open, blockers: blockers.get(Number(r.id)) ?? 0,
  }]));
}

async function readConnection(acc: number, repoIds: number[]): Promise<{ lastAt: Date | null; pending: number; failed: number }> {
  const { rows } = await pool.query<{ last_at: Date | null; pending: number; failed: number }>(
    `SELECT (SELECT max(x.received_at) FROM unnest($2::bigint[]) AS t(id)
              CROSS JOIN LATERAL (SELECT e.received_at FROM git_events e
                WHERE e.account_id = $1 AND e.repo_id = t.id ORDER BY e.received_at DESC LIMIT 1) x) AS last_at,
            (count(*) FILTER (WHERE e.error IS NULL))::int AS pending, (count(*) FILTER (WHERE e.error IS NOT NULL))::int AS failed
       FROM git_events e WHERE e.account_id = $1 AND e.repo_id = ANY($2::bigint[]) AND e.applied_at IS NULL`, [acc, repoIds]);
  return { lastAt: rows[0]?.last_at ?? null, pending: rows[0]?.pending ?? 0, failed: rows[0]?.failed ?? 0 };
}

/** Когда у задачи появился первый код. Перенесённые связи времени работы не помнят. */
async function firstCode(acc: number, recordIds: number[]): Promise<Map<number, Date>> {
  if (!recordIds.length) return new Map();
  const { rows } = await pool.query<{ record_id: string; at: Date }>(
    `SELECT record_id, min(created_at) AS at FROM git_links
      WHERE account_id = $1 AND record_id = ANY($2::bigint[]) AND source <> 'migration' GROUP BY record_id`, [acc, recordIds]);
  return new Map(rows.map((r) => [Number(r.record_id), r.at]));
}

const capped = <T>(items: T[], limit = ROWS_LIMIT): CodeList<T> => ({ total: items.length, items: items.slice(0, limit) });

/** Окружения схемы по репозиториям проекта. */
function schemeTargets(scheme: DeployScheme | null, repos: readonly Repo[]): EnvTarget[] {
  return (scheme?.stages ?? []).flatMap((s, stage) => repos.flatMap((r) => {
    const t = targetFor(s, r.id);
    return t ? [{ repoId: r.id, environment: t.environment.toLowerCase(), stage }] : [];
  }));
}

export async function readCodePath(projectId: number, viewer: Viewer, now = new Date()): Promise<CodePath> {
  await assertProjectAccess(projectId, viewer);
  const acc = await accountId();
  const [rights, head, repos, shown] = await Promise.all([
    rightsOfViewer(projectId, viewer), readHead(acc, projectId), readRepos(acc, projectId), deploySchemeFor(projectId, viewer),
  ]);
  if (!rights) throw Object.assign(new Error('Проект не найден'), { status: 404 });
  const staff = viewer.isStaff;
  // Репозитории ведут владелец и администратор (git/routes.ts), проект — кто вправе его менять.
  const keepsRepos = staff && (viewer.role === 'owner' || viewer.role === 'admin');
  const canManage = keepsRepos || (staff && rights.edit === true);
  const saved = shown.scheme;
  const scheme = saved?.enabled && saved.stages.length ? saved : null;
  const repoIds = repos.map((r) => r.id);
  const repoOf = new Map(repos.map((r) => [r.id, r]));
  const envs = schemeTargets(scheme, repos);
  const lastStage = (scheme?.stages.length ?? 0) - 1;

  const base: CodePath = {
    projectId, ...head, externalUrl: staff ? head.externalUrl : '', canManage,
    repos: repos.map((r) => ({ id: r.id, name: r.name, defaultBranch: r.defaultBranch, url: `${r.baseUrl}/${r.projectPath.split('/').map(encodeURIComponent).join('/')}` })),
    scheme: scheme ? 'on' : saved ? 'off' : 'none', schemeProduct: shown.product,
    tasks: [], branches: capped([]), mrs: capped([]), builds: capped([]), stages: [], history: staff ? capped([]) : null,
    stats: null, link: null, journalSince: null,
  };
  if (!repos.length) return base;

  const [pushes, mrRows, pipelines, jobs, deployRows, connection, closedRepos] = await Promise.all([
    readPushes(acc, repoIds), readMrs(acc, repoIds), readPipelines(acc, repoIds), readJobs(acc, repoIds),
    readDeployments(acc, repoIds, envs), staff ? readConnection(acc, repoIds) : null,
    canManage && !keepsRepos ? reposOfClosedProjects(acc, repoIds, viewer) : new Set<number>(),
  ]);
  /** Вправе видеть код репозитория, за которым нет задачи. */
  const manages = (repoId: number): boolean => canManage && !closedRepos.has(repoId);
  const branchMap = liveBranches(pushes);
  const mrMap = currentMrs(mrRows);
  const deployments = withRollbacks(deployRows);
  const sharedNames = new Set(scheme ? stageBranches(scheme) : []);
  /** Ветка этапа или основная: общая для всех, её имя ничьей работы не выдаёт. */
  const isShared = (repoId: number, name: string): boolean => sharedNames.has(name) || repoOf.get(repoId)?.defaultBranch === name;

  const [links, deliveries] = await Promise.all([
    readLinks(acc, repoIds, [...branchMap.values()], [...mrMap.values()],
      [...pipelines, ...deployRows].map((x) => x.ref), pipelines.flatMap((x) => x.mrIid ?? [])),
    readDeliveries(acc, envs, lastStage, deployments.map((d) => d.id), repoIds),
  ]);
  const recordIds = new Set<number>(deliveries.map((d) => d.recordId));
  for (const map of [links.branches, links.mrs]) for (const ids of map.values()) for (const id of ids) recordIds.add(id);
  for (const list of links.commits.values()) for (const c of list) recordIds.add(c.recordId);
  const tasks = await readTasks(acc, [...recordIds], viewer);

  // ── Чей это код ────────────────────────────────────────────────────────────
  const byCommits = (repoId: number, shas: readonly string[]): number[] => shas.flatMap((sha) =>
    (links.commits.get(refKey(repoId, sha.slice(0, 7))) ?? []).filter((c) => sha.startsWith(c.ref) || c.ref.startsWith(sha)).map((c) => c.recordId));
  const branchAccess = (repoId: number, name: string) => {
    const b = branchMap.get(refKey(repoId, name));
    return codeAccess(links.branches.get(refKey(repoId, name)) ?? [], b ? byCommits(repoId, [...b.ownShas, b.headSha]) : [], tasks, manages(repoId));
  };
  const mrAccess = (m: MrView) => {
    const shared = isShared(m.repoId, m.source);
    const source = shared ? undefined : branchMap.get(refKey(m.repoId, m.source));
    return codeAccess(
      [...(links.mrs.get(refKey(m.repoId, m.iid)) ?? []), ...(shared ? [] : links.branches.get(refKey(m.repoId, m.source)) ?? [])],
      byCommits(m.repoId, [...m.landedShas, ...(source?.ownShas ?? [])]), tasks, manages(m.repoId));
  };

  const buildByMr = new Map(pipelines.filter((p) => p.mrIid != null).map((p) => [refKey(p.repoId, p.mrIid!), p]));
  const buildByRef = new Map(pipelines.filter((p) => p.mrIid == null).map((p) => [refKey(p.repoId, p.ref), p]));
  const urlOf = (repoId: number, kind: 'commit' | 'mr' | 'branch' | 'pipeline', ref: string): string => buildGitUrl(repoOf.get(repoId)!, kind, ref);
  const headOf = (repoId: number, sha: string | null, title: string): CodeRow['head'] =>
    (sha && manages(repoId) ? { url: urlOf(repoId, 'commit', sha), title } : null);

  const mrView = (m: MrView): CodeMr | null => {
    const access = mrAccess(m);
    if (!access.shown) return null;
    const build = buildByMr.get(refKey(m.repoId, m.iid)) ?? buildByRef.get(refKey(m.repoId, m.source));
    return {
      repoId: m.repoId, iid: m.iid, url: urlOf(m.repoId, 'mr', String(m.iid)), title: m.title, state: m.state, source: m.source, target: m.target,
      author: staff ? m.author : null, reviewers: staff ? m.reviewers : [], since: m.since.toISOString(),
      release: sharedNames.has(m.source), orphan: access.orphan, taskIds: access.tasks, head: headOf(m.repoId, m.headSha, m.headTitle),
      build: build ? { status: build.status, url: urlOf(m.repoId, 'pipeline', String(build.id)) } : null,
    };
  };
  const oldestFirst = (a: { since: string }, b: { since: string }): number => a.since.localeCompare(b.since);
  const present = <T>(x: T | null): x is T => x !== null;

  const allMrs = [...mrMap.values()];
  const openMrs = allMrs.filter((m) => m.state === 'opened' || m.state === 'draft');
  const underReview = new Set(openMrs.map((m) => refKey(m.repoId, m.source)));
  /** Ветку влили, но не удалили: работы в ней больше нет. */
  const mergedHeads = new Set(allMrs.filter((m) => m.state === 'merged' && m.headSha).map((m) => refKey(m.repoId, m.headSha!)));

  const branches = [...branchMap.values()].flatMap((b): CodeBranch[] => {
    const key = refKey(b.repoId, b.name);
    // Без своих коммитов показывать нечего: ветку завели, но ещё не работали.
    if (isShared(b.repoId, b.name) || underReview.has(key) || mergedHeads.has(refKey(b.repoId, b.headSha)) || !b.ownShas.length) return [];
    const access = branchAccess(b.repoId, b.name);
    return access.shown ? [{
      repoId: b.repoId, name: b.name, url: urlOf(b.repoId, 'branch', b.name), author: staff ? b.author : null,
      commits: b.ownShas.length, moreCommits: b.moreCommits, since: b.firstPushAt.toISOString(), lastPushAt: b.lastPushAt.toISOString(),
      orphan: access.orphan, taskIds: access.tasks, head: headOf(b.repoId, b.headSha, b.headTitle),
    }] : [];
  }).sort((a, b) => a.lastPushAt.localeCompare(b.lastPushAt));

  const mrs = openMrs.map(mrView).filter(present)
    .sort((a, b) => Number(a.state === 'draft') - Number(b.state === 'draft') || oldestFirst(a, b));

  // ── Сборка ─────────────────────────────────────────────────────────────────
  const mergedAs = new Map(allMrs.filter((m) => m.state === 'merged').flatMap((m) => m.landedShas.map((sha) => [refKey(m.repoId, sha), m] as const)));
  const builds = pipelines.flatMap((p): CodeBuild[] => {
    const active = isActiveBuild(p.status);
    if (!active && p.status !== 'failed') return [];
    const mr = p.mrIid == null ? undefined : mrMap.get(refKey(p.repoId, p.mrIid));
    const shared = p.mrIid == null && isShared(p.repoId, p.ref);
    const live = p.mrIid == null
      ? shared || (branchMap.has(refKey(p.repoId, p.ref)) && !mergedHeads.has(refKey(p.repoId, p.sha)))
      : !mr || mr.state === 'opened' || mr.state === 'draft';
    // Упавшая сборка влитого MR или удалённой ветки никого уже не держит.
    if (!active && !live) return [];
    const landed = shared ? mergedAs.get(refKey(p.repoId, p.sha)) : undefined;
    const subject = mr ?? landed;
    const access = subject ? mrAccess(subject)
      : p.mrIid == null && !shared ? branchAccess(p.repoId, p.ref)
        : codeAccess(p.mrIid == null ? [] : links.mrs.get(refKey(p.repoId, p.mrIid)) ?? [], byCommits(p.repoId, [p.sha]), tasks, manages(p.repoId));
    // Сборку основной ветки и веток этапов ждут все; чья в ней работа, видно по своим задачам.
    if (!access.shown && !(shared && staff)) return [];
    const lost = isLostBuild(p.status, p.since, now);
    return [{
      id: p.id, repoId: p.repoId, url: urlOf(p.repoId, 'pipeline', String(p.id)), ref: p.ref, mrIid: p.mrIid, status: p.status,
      since: p.since.toISOString(), lost, jobs: active && !lost && staff ? jobs.get(refKey(p.repoId, p.id)) ?? [] : [],
      orphan: access.orphan && !shared, taskIds: access.tasks,
    }];
  }).sort((a, b) => Number(a.lost) - Number(b.lost) || Number(isActiveBuild(b.status)) - Number(isActiveBuild(a.status)) || oldestFirst(a, b));

  // ── Этапы и история ────────────────────────────────────────────────────────
  const tasksOfDeploy = new Map<number, number[]>();
  const hiddenOnly = new Set<number>();
  for (const d of deliveries) {
    for (const id of new Set([d.deploymentId, d.failedId])) {
      if (id == null) continue;
      if (tasks.has(d.recordId)) tasksOfDeploy.set(id, [...(tasksOfDeploy.get(id) ?? []), d.recordId]);
      else hiddenOnly.add(id);
    }
  }
  /** На этап могли выложить прямо из рабочей ветки. Имя версии (v1.2.0) работы не выдаёт, имя ветки — может. */
  const refShown = (d: DeployView): boolean => {
    if (isShared(d.repoId, d.ref)) return true;
    const access = branchAccess(d.repoId, d.ref);
    return access.shown || (access.orphan && /^v?\d+(\.\d+)*$/.test(d.ref));
  };
  const deployView = (d: DeployView): CodeDeployment => {
    const stage = scheme?.stages[stageIndexByEnvironment(scheme, d.repoId, d.environment)];
    return {
      id: d.id, repoId: d.repoId, environment: d.environment, stageId: stage?.id ?? null, status: d.status, ref: refShown(d) ? d.ref : '', sha: d.sha.slice(0, 10),
      url: urlOf(d.repoId, 'commit', d.sha), at: d.at.toISOString(), rollback: d.rollback, taskIds: tasksOfDeploy.get(d.id) ?? [],
    };
  };
  /** Имя временного окружения и ветки может выдать чужую работу: их показываем по тем же правилам, что код. */
  const deployShown = (d: DeployView): boolean => {
    if ((scheme && stageIndexByEnvironment(scheme, d.repoId, d.environment) >= 0) || isShared(d.repoId, d.ref)) return true;
    if (tasksOfDeploy.has(d.id)) return true;
    return !hiddenOnly.has(d.id) && branchAccess(d.repoId, d.ref).shown;
  };

  const stages = (scheme?.stages ?? []).map((s, index): CodeStage => {
    const targets: CodeStageTarget[] = [];
    const waiting: CodeMr[] = [];
    let known = false;
    for (const repo of repos) {
      const t = targetFor(s, repo.id);
      if (!t) continue;
      const here = deployments.filter((d) => d.repoId === repo.id && d.environment.toLowerCase() === t.environment.toLowerCase());
      const current = here.find((d) => d.status === 'success') ?? null;
      const latest = here[0] && here[0] !== current && here[0].status !== 'canceled' ? here[0] : null;
      targets.push({ repoId: repo.id, branch: t.branch, environment: t.environment, current: current && deployView(current), latest: latest && deployView(latest) });
      if (current?.pushEventId == null) continue;
      known = true;
      const ahead = shasAfter(pushes, repo.id, t.branch, current.pushEventId);
      if (!ahead.size) continue;
      waiting.push(...allMrs
        .filter((m) => m.repoId === repo.id && m.state === 'merged' && m.target === t.branch && m.landedShas.some((sha) => ahead.has(sha)))
        .map(mrView).filter(present));
    }
    const at = new Map<number, Date>();
    for (const d of deliveries) {
      if (d.stage !== index || index === lastStage || !d.at || !tasks.has(d.recordId)) continue;
      const prev = at.get(d.recordId);
      if (!prev || prev < d.at) at.set(d.recordId, d.at);
    }
    const rows = [...at].sort((a, b) => a[1].getTime() - b[1].getTime()).map(([id, when]) => ({ id, at: when.toISOString() }));
    return {
      id: s.id, name: s.name, kind: s.kind, targets: staff ? targets : [], tasks: rows.slice(0, ROWS_LIMIT), tasksTotal: rows.length,
      waiting: known ? capped(waiting.sort(oldestFirst)) : null,
    };
  });

  const result: CodePath = {
    ...base, branches: capped(branches), mrs: capped(mrs), builds: capped(builds), stages,
    journalSince: journalSince(pushes, mrRows),
  };
  if (staff) {
    result.history = capped(deployments.filter((d) => ['success', 'failed'].includes(d.status) && deployShown(d)).map(deployView), HISTORY_LIMIT);
    result.stats = await readStats(acc, {
      deployments: deployments.filter((d) => (scheme
        ? stageIndexByEnvironment(scheme, d.repoId, d.environment) === lastStage
        : stageOf(d.environment, d.tier) === 'prod') && deployShown(d)),
      merged: allMrs.filter((m) => m.state === 'merged' && mrAccess(m).shown), tasksOfDeploy, now,
    });
    result.link = {
      lastEventAt: connection?.lastAt?.toISOString() ?? null,
      pending: canManage ? connection?.pending ?? 0 : null, failed: canManage ? connection?.failed ?? 0 : null,
      apiToken: canManage ? !!(process.env.GITLAB_TOKEN || '').trim() : null,
    };
  }
  result.tasks = mentioned(result, tasks);
  if (!staff) {
    // Настройки кода внешним закрыты (/projects/:id/code): отдаём только репозитории показанного.
    const used = new Set([...result.branches.items, ...result.mrs.items, ...result.builds.items,
      ...result.stages.flatMap((s) => s.waiting?.items ?? [])].map((x) => x.repoId));
    result.repos = result.repos.filter((r) => used.has(r.id));
  }
  return result;
}

/** Самое раннее событие, если журнал обрезан; null — прочитан целиком. */
function journalSince(...lists: ReadonlyArray<ReadonlyArray<{ at: Date }>>): string | null {
  const cut = lists.filter((l) => l.length >= JOURNAL_LIMIT).map((l) => Math.min(...l.map((x) => x.at.getTime())));
  return cut.length ? new Date(Math.max(...cut)).toISOString() : null;
}

async function readStats(acc: number, input: {
  deployments: readonly DeployView[]; merged: readonly MrView[]; tasksOfDeploy: ReadonlyMap<number, number[]>; now: Date;
}): Promise<NonNullable<CodePath['stats']>> {
  const from = new Date(input.now.getTime() - STATS_DAYS * 86_400_000);
  const recent = input.deployments.filter((d) => d.at >= from);
  const done = recent.filter((d) => d.status === 'success');
  const arrived = new Map<number, Date>();
  for (const d of done) for (const id of input.tasksOfDeploy.get(d.id) ?? []) {
    const prev = arrived.get(id);
    if (!prev || prev > d.at) arrived.set(id, d.at);
  }
  const started = await firstCode(acc, [...arrived.keys()]);
  return {
    days: STATS_DAYS, deployments: done.length, rollbacks: done.filter((d) => d.rollback).length,
    failed: recent.filter((d) => d.status === 'failed').length,
    reviewHours: averageHours(input.merged.filter((m) => m.since >= from).map((m) => [m.createdAt, m.since] as const)),
    toProdHours: averageHours([...arrived].flatMap(([id, at]) => (started.has(id) ? [[started.get(id)!, at] as const] : []))),
  };
}

/** Только задачи, на которые ответ ссылается: лишние строки экрану не нужны. */
function mentioned(r: CodePath, tasks: ReadonlyMap<number, CodeTask>): CodeTask[] {
  const ids = new Set<number>();
  const take = (rows: ReadonlyArray<{ taskIds: number[] }>): void => { for (const x of rows) for (const id of x.taskIds) ids.add(id); };
  take(r.branches.items); take(r.mrs.items); take(r.builds.items); take(r.history?.items ?? []);
  for (const s of r.stages) {
    take(s.waiting?.items ?? []);
    for (const t of s.tasks) ids.add(t.id);
    for (const t of s.targets) take([t.current, t.latest].filter((d) => d !== null));
  }
  return [...ids].flatMap((id) => tasks.get(id) ?? []);
}
