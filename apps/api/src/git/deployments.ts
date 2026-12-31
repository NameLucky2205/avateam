// Выкладки и стадия задачи (git_deployments, git_record_deliveries; миграция 0244; GitLab #165).
//
// Задачи выкладки — те, чьи коммиты или MR попали в основную ветку
// (git_links.landed_event_id) не позже push-а, которым приехал выложенный
// коммит, и после прошлой выкладки этой задачи в то же окружение. Граница —
// номер события в журнале: события одного репозитория идут по порядку.
//
// У проекта со схемой выкладки (GitLab #383) этап едет из своей ветки — тестовая
// ветка основной не является. Тогда «попал в ветку» считается по push-ам и MR из
// того же журнала (branchLandings): выпуск одним MR приносит задачи всех веток,
// из которых его собрали (GitLab #384). Там же запоминаем, какие именно связи с
// кодом выложены (link_ids): по ним карточка знает, весь ли код задачи на проде.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';
import { buildGitUrl, type GitProvider } from './urls.js';
import { deployBranch, deploySchemeOfRecord, deploySchemesOfRecords } from '../dev/deploy-scheme.js';
import { branchOfEnvironment, landingsOf, stageIndexByEnvironment, type BranchPush, type DeployScheme, type MergeFact } from '../dev/deploy-scheme-rules.js';
import { notifyTicketsOnProdDeployment } from '../helpdesk/dev-feedback.js';

const lg = log('git');

const FINAL = new Set(['success', 'failed', 'canceled']);

const PROD_TIERS = ['production'] as const;
const PROD_ENVS = ['production', 'prod'] as const;
const TEST_TIERS = ['staging', 'testing'] as const;
const TEST_ENVS = ['test', 'testing', 'staging', 'stage'] as const;

/** Окружение → короткая стадия для бейджа: prod, test или само имя. */
export function stageOf(environment: string, tier: string): string {
  const t = tier.toLowerCase();
  const e = environment.toLowerCase();
  if ((PROD_TIERS as readonly string[]).includes(t) || (PROD_ENVS as readonly string[]).includes(e)) return 'prod';
  if ((TEST_TIERS as readonly string[]).includes(t) || (TEST_ENVS as readonly string[]).includes(e)) return 'test';
  return environment.slice(0, 40);
}

/**
 * SQL-условие, равносильное `stageOf(environment, tier) === 'test'` (#529).
 * Держим рядом с `stageOf`, чтобы фильтрация тестовых выкладок в SQL и JS не расходилась.
 */
export function isTestDeploySql(alias: 'd' | 'git_deployments' = 'd'): string {
  if (alias !== 'd' && alias !== 'git_deployments') {
    throw new Error(`Unsupported git_deployments SQL alias: ${String(alias)}`);
  }
  const tier = `lower(COALESCE(${alias}.tier, ''))`;
  const env = `lower(COALESCE(${alias}.environment, ''))`;
  const list = (items: readonly string[]) => items.map((s) => `'${s}'`).join(', ');
  return `(NOT (${tier} IN (${list(PROD_TIERS)}) OR ${env} IN (${list(PROD_ENVS)}))`
    + ` AND (${tier} IN (${list(TEST_TIERS)}) OR ${env} IN (${list(TEST_ENVS)})))`;
}

export interface DeploymentAttrs {
  id: number;
  environment: string;
  tier: string;
  status: string;
  sha: string;
  ref: string;
  jobId: number | null;
  statusChangedAt: string | null;
}

export interface DeploymentOutcome {
  final: boolean;
  status: string;
  stage: string;
  /** Внутренний номер строки git_deployments (присутствует при итоговом событии). */
  deploymentId?: number;
  /** Задачи, которым проставлена стадия (или пометка о неудаче). */
  records: number[];
  /**
   * Из них — приехавшие именно этой выкладкой. Расходятся только у ветки этапа:
   * первая выкладка после настройки схемы находит и давно выложенные задачи —
   * стадия им нужна, а сообщение в ленту и смена статуса — нет.
   */
  fresh: number[];
}

/** Push основной ветки, которым приехал коммит, — по журналу событий. */
export async function pushEventOf(repoId: number, ref: string, sha: string): Promise<number | null> {
  const acc = await accountId();
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM git_events
      WHERE account_id = $1 AND repo_id = $2 AND event_kind = 'push' AND payload->>'ref' = $3
        AND (payload->>'after' = $4 OR payload->'commits' @> jsonb_build_array(jsonb_build_object('id', $4::text)))
      ORDER BY id DESC LIMIT 1`,
    [acc, repoId, `refs/heads/${ref}`, sha]);
  return rows[0] ? Number(rows[0].id) : null;
}

/** Была ли удачная выкладка того, что приехало этим событием или позже. */
export async function deployedSince(repoId: number, pushEventId: number | null): Promise<boolean> {
  if (pushEventId == null) return false;
  const r = await pool.query(
    `SELECT 1 FROM git_deployments
      WHERE account_id = $1 AND repo_id = $2 AND status = 'success' AND push_event_id >= $3 LIMIT 1`,
    [await accountId(), repoId, pushEventId]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * События выкладок этапа, которые пришли раньше push-а с выложенным коммитом: задач у
 * них тогда не нашлось. Окружения вне схемы сюда не попадают.
 */
export async function earlyDeployments(repoId: number, branch: string, shas: readonly string[]): Promise<Array<{ eventId: number; payload: unknown }>> {
  const { rows } = await pool.query<{ event_id: string; environment: string; payload: unknown }>(
    `SELECT d.event_id, d.environment, e.payload
       FROM git_deployments d JOIN git_events e ON e.id = d.event_id AND e.account_id = d.account_id
      WHERE d.account_id = $1 AND d.repo_id = $2 AND d.push_event_id IS NULL AND d.status IN ('success', 'failed')
        AND d.sha = ANY($3::text[])
      ORDER BY d.id`,
    [await accountId(), repoId, shas.map((s) => s.toLowerCase())]);
  const out: Array<{ eventId: number; payload: unknown }> = [];
  for (const r of rows) {
    if (await deployBranch(repoId, r.environment) === branch) out.push({ eventId: Number(r.event_id), payload: r.payload });
  }
  return out;
}

/** Push-и всех веток репозитория и влитые MR — по журналу событий. */
async function branchJournal(repoId: number): Promise<{ pushes: Map<string, BranchPush[]>; merges: MergeFact[] }> {
  const acc = await accountId();
  const [pushRows, mergeRows] = await Promise.all([
    pool.query<{ id: string; branch: string; after: string | null; created: boolean; shas: string[] }>(
      `SELECT id, substr(payload->>'ref', 12) AS branch, lower(payload->>'after') AS after,
              COALESCE(payload->>'before' ~ '^0+$', false) AS created,
              ARRAY(SELECT lower(c->>'id') FROM jsonb_array_elements(
                CASE WHEN jsonb_typeof(payload->'commits') = 'array' THEN payload->'commits' ELSE '[]'::jsonb END) c
               WHERE c->>'id' IS NOT NULL) AS shas
         FROM git_events
        WHERE account_id = $1 AND repo_id = $2 AND event_kind = 'push' AND payload->>'ref' LIKE 'refs/heads/%'
        ORDER BY id`, [acc, repoId]),
    pool.query<{ merge_sha: string; head_sha: string }>(
      `SELECT DISTINCT lower(payload#>>'{object_attributes,merge_commit_sha}') AS merge_sha,
              lower(payload#>>'{object_attributes,last_commit,id}') AS head_sha
         FROM git_events
        WHERE account_id = $1 AND repo_id = $2 AND event_kind = 'merge_request'
          AND payload#>>'{object_attributes,state}' = 'merged'
          AND payload#>>'{object_attributes,merge_commit_sha}' IS NOT NULL
          AND payload#>>'{object_attributes,last_commit,id}' IS NOT NULL`, [acc, repoId]),
  ]);
  const pushes = new Map<string, BranchPush[]>();
  for (const r of pushRows.rows) {
    const list = pushes.get(r.branch) ?? [];
    list.push({ id: Number(r.id), after: /^0*$/.test(r.after ?? '') ? '' : r.after!, shas: r.shas, created: r.created });
    pushes.set(r.branch, list);
  }
  return { pushes, merges: mergeRows.rows.map((r) => ({ mergeSha: r.merge_sha, headSha: r.head_sha })) };
}

/** Каким push-ем коммиты приехали в ветку этапа. */
async function branchLandings(repoId: number, branch: string, upTo?: number): Promise<Map<string, number>> {
  const { pushes, merges } = await branchJournal(repoId);
  return landingsOf(branch, pushes, merges, upTo);
}

/**
 * Связи с кодом, приехавшие в ветку этапа: $4/$5 — коммит и push, которым он приехал.
 * У основной ветки ($8) годится и её собственная отметка: MR в ней отмечает само
 * событие слияния. Номера параметров общие для запросов ниже.
 */
const LANDED_LINKS_SQL = `
  landed AS (SELECT * FROM unnest($4::text[], $5::bigint[]) AS t(sha, event_id)),
  links AS (
    SELECT f.record_id, f.id, min(f.event_id) AS event_id FROM (
      SELECT l.record_id, l.id, x.event_id
        FROM git_links l
        JOIN landed x ON left(x.sha, 7) = left(CASE WHEN l.kind = 'mr' THEN l.head_sha ELSE l.ref END, 7)
          AND ((l.kind = 'commit' AND left(x.sha, length(l.ref)) = l.ref)
            OR (l.kind = 'mr' AND l.state = 'merged' AND x.sha = l.head_sha))
       WHERE l.account_id = $1 AND l.repo_id = $2 AND l.kind IN ('commit', 'mr')
      UNION ALL
      SELECT l.record_id, l.id, l.landed_event_id
        FROM git_links l
       WHERE $8::boolean AND l.account_id = $1 AND l.repo_id = $2 AND l.kind IN ('commit', 'mr') AND l.landed_event_id <= $7
    ) f GROUP BY f.record_id, f.id)`;

interface CoveredRecords {
  records: number[];
  fresh: number[];
  /** Пары «задача — связь с кодом»: весь код этих задач, который теперь на окружении. */
  links: Array<{ recordId: number; linkId: number }>;
}

/** Записи выкладки из ветки этапа: коммиты и MR, приехавшие в неё не позже выложенного push-а. */
async function coveredByBranch(
  repoId: number, environment: string, source: StageSource, deploymentId: number,
): Promise<CoveredRecords> {
  const acc = await accountId();
  const landings = await branchLandings(repoId, source.branch, source.pushEventId);
  const { rows } = await pool.query<{ record_id: string; fresh: boolean; link_ids: Array<string | number> }>(
    `WITH ${LANDED_LINKS_SQL},
          prev AS (
            SELECT max(push_event_id) AS event_id FROM git_deployments
             WHERE account_id = $1 AND repo_id = $2 AND environment = $3 AND status = 'success' AND id <> $6
               AND push_event_id <= $7),
          marked AS (
            SELECT k.record_id, k.id, prev.event_id IS NULL OR k.event_id > prev.event_id AS fresh,
                   d.push_event_id IS NULL OR k.event_id > d.push_event_id
                     OR d.deployment_id = $6 OR d.failed_deployment_id = $6 AS covered
              FROM links k CROSS JOIN prev
              LEFT JOIN git_record_deliveries d
                ON d.record_id = k.record_id AND d.repo_id = $2 AND d.environment = $3)
     SELECT record_id, COALESCE(bool_or(fresh) FILTER (WHERE covered), false) AS fresh, array_agg(id) AS link_ids
       FROM marked GROUP BY record_id HAVING bool_or(covered)`,
    [acc, repoId, environment, [...landings.keys()], [...landings.values()], deploymentId, source.pushEventId, source.isDefault]);
  return {
    records: rows.map((r) => Number(r.record_id)),
    fresh: rows.filter((r) => r.fresh).map((r) => Number(r.record_id)),
    links: rows.flatMap((r) => r.link_ids.map((id) => ({ recordId: Number(r.record_id), linkId: Number(id) }))),
  };
}

/** Запомнить, какой код задач теперь на окружении (миграция 0330). */
async function saveDeliveredLinks(repoId: number, environment: string, links: CoveredRecords['links']): Promise<void> {
  if (!links.length) return;
  await pool.query(
    `UPDATE git_record_deliveries d SET link_ids = x.ids
       FROM (SELECT t.record_id, array_agg(DISTINCT t.link_id) AS ids
               FROM unnest($4::bigint[], $5::bigint[]) AS t(record_id, link_id) GROUP BY t.record_id) x
      WHERE d.account_id = $1 AND d.repo_id = $2 AND d.environment = $3 AND d.record_id = x.record_id`,
    [await accountId(), repoId, environment, links.map((l) => l.recordId), links.map((l) => l.linkId)]);
}

interface StageSource { branch: string; pushEventId: number; isDefault: boolean }

/**
 * Push, которым приехал выложенный коммит. stage — выкладка этапа схемы: задачи ищем по
 * его ветке; null — по отметке основной ветки, как без схемы.
 */
async function deploymentSource(repoId: number, d: DeploymentAttrs, sha: string): Promise<{ pushEventId: number | null; stage: StageSource | null }> {
  const branch = await deployBranch(repoId, d.environment);
  if (branch) {
    // Ветка этапа, а не ref выкладки: прод нередко выкладывают по тегу.
    const pushEventId = await pushEventOf(repoId, branch, sha);
    if (pushEventId != null) {
      return { pushEventId, stage: { branch, pushEventId, isDefault: branch === await defaultBranchOf(repoId) } };
    }
  }
  return { pushEventId: await pushEventOf(repoId, d.ref, sha), stage: null };
}

async function defaultBranchOf(repoId: number): Promise<string | null> {
  return (await pool.query<{ default_branch: string | null }>(
    'SELECT default_branch FROM git_repos WHERE id = $1 AND account_id = $2', [repoId, await accountId()])).rows[0]?.default_branch ?? null;
}

/** Записи выкладки: попавшее в ветку после прошлой выкладки задачи и не позже этой. */
async function coveredRecords(repoId: number, environment: string, sha: string, pushEventId: number | null, deploymentId: number): Promise<number[]> {
  const acc = await accountId();
  if (pushEventId == null) {
    // Push не нашёлся (журнал моложе выкладки, ручной перезапуск старого коммита):
    // только задачи, у которых этот самый коммит или MR с ним.
    const { rows } = await pool.query<{ record_id: string }>(
      `SELECT DISTINCT record_id FROM git_links
        WHERE account_id = $1 AND repo_id = $2
          AND ((kind = 'commit' AND left($3, length(ref)) = ref) OR (kind = 'mr' AND head_sha = $3))`,
      [acc, repoId, sha]);
    return rows.map((r) => Number(r.record_id));
  }
  const { rows } = await pool.query<{ record_id: string }>(
    `SELECT DISTINCT l.record_id FROM git_links l
       LEFT JOIN git_record_deliveries d
         ON d.record_id = l.record_id AND d.repo_id = l.repo_id AND d.environment = $3
      WHERE l.account_id = $1 AND l.repo_id = $2
        AND l.landed_event_id IS NOT NULL AND l.landed_event_id <= $4
        AND (d.push_event_id IS NULL OR l.landed_event_id > d.push_event_id
             OR d.deployment_id = $5 OR d.failed_deployment_id = $5)`,
    [acc, repoId, environment, pushEventId, deploymentId]);
  return rows.map((r) => Number(r.record_id));
}

/** Записать событие выкладки; на итоговом — проставить стадию задачам. */
export async function recordDeployment(repoId: number, d: DeploymentAttrs, eventId: number | null): Promise<DeploymentOutcome> {
  const acc = await accountId();
  const sha = d.sha.toLowerCase();
  const stage = stageOf(d.environment, d.tier);
  const changedAt = d.statusChangedAt && !Number.isNaN(Date.parse(d.statusChangedAt)) ? new Date(d.statusChangedAt) : new Date();
  const up = await pool.query<{ id: string }>(
    `INSERT INTO git_deployments (account_id, repo_id, external_id, environment, tier, status, sha, ref, job_id, status_changed_at, event_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     ON CONFLICT (repo_id, external_id) DO UPDATE
       SET status = EXCLUDED.status, status_changed_at = EXCLUDED.status_changed_at, event_id = EXCLUDED.event_id,
           updated_at = now()
       WHERE NOT (git_deployments.status = ANY($12::text[]) AND NOT (EXCLUDED.status = ANY($12::text[])))
     RETURNING id`,
    [acc, repoId, d.id, d.environment.slice(0, 100), d.tier.slice(0, 40), d.status.slice(0, 40), sha, d.ref.slice(0, 250),
      d.jobId, changedAt, eventId, [...FINAL]]);
  const final = d.status === 'success' || d.status === 'failed';
  // Запоздавшее «идёт» после итога — строка не обновилась, стадию не трогаем.
  if (!final || !up.rows[0]) return { final: false, status: d.status, stage, records: [], fresh: [] };
  const deploymentId = Number(up.rows[0].id);

  const { pushEventId, stage: source } = await deploymentSource(repoId, d, sha);
  await pool.query('UPDATE git_deployments SET push_event_id = $2 WHERE id = $1', [deploymentId, pushEventId]);
  let covered: CoveredRecords;
  if (source) covered = await coveredByBranch(repoId, d.environment, source, deploymentId);
  else {
    const all = await coveredRecords(repoId, d.environment, sha, pushEventId, deploymentId);
    covered = { records: all, fresh: all, links: [] };
  }
  const { records, fresh } = covered;
  if (!records.length) return { final, status: d.status, stage, deploymentId, records, fresh };

  if (d.status === 'success') {
    // Состав прежней выкладки к этой не относится: у этапа схемы его тут же запишет
    // saveDeliveredLinks, а без схемы он неизвестен (GitLab #386).
    await pool.query(
      `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, deployment_id, sha, deployed_at, push_event_id)
       SELECT $1, r, $2, $3, $4, $5, $6, $7, $8 FROM unnest($9::bigint[]) AS r
       ON CONFLICT (record_id, repo_id, environment) DO UPDATE
         SET deployment_id = EXCLUDED.deployment_id, sha = EXCLUDED.sha, deployed_at = EXCLUDED.deployed_at, stage = EXCLUDED.stage,
             push_event_id = GREATEST(COALESCE(git_record_deliveries.push_event_id, 0), COALESCE(EXCLUDED.push_event_id, 0)),
             link_ids = NULL, updated_at = now()`,
      [acc, repoId, d.environment, stage, deploymentId, sha, changedAt, pushEventId, records]);
    await saveDeliveredLinks(repoId, d.environment, covered.links);
    if (stage === 'prod' && fresh.length > 0) {
      try {
        await notifyTicketsOnProdDeployment(acc, fresh, d.ref, sha, null);
      } catch (err) {
        lg.warn({ err, repoId, deploymentId }, 'не удалось уведомить обращения о выкладке на прод');
      }
    }
  } else {
    await pool.query(
      `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, failed_deployment_id, failed_sha, failed_at)
       SELECT $1, r, $2, $3, $4, $5, $6, $7 FROM unnest($8::bigint[]) AS r
       ON CONFLICT (record_id, repo_id, environment) DO UPDATE
         SET failed_deployment_id = EXCLUDED.failed_deployment_id, failed_sha = EXCLUDED.failed_sha,
             failed_at = EXCLUDED.failed_at, updated_at = now()`,
      [acc, repoId, d.environment, stage, deploymentId, sha, changedAt, records]);
  }
  return { final, status: d.status, stage, deploymentId, records, fresh };
}

/**
 * Связь появилась после push-а в основную ветку (агент приложил коммит руками
 * уже после слияния): отметить попадание по журналу и, если выкладка с ним
 * уже была, — проставить стадию. Иначе такая задача так и висела бы «не выложенной».
 */
export async function catchUpLink(recordId: number, repoId: number, fullSha: string): Promise<void> {
  const sha = fullSha.toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) return;
  try {
    const acc = await accountId();
    const scheme = await deploySchemeOfRecord(recordId);
    const deps = await pool.query<{ id: string; environment: string; tier: string; sha: string; status_changed_at: Date; push_event_id: string }>(
      `SELECT DISTINCT ON (environment) id, environment, tier, sha, status_changed_at, push_event_id
         FROM git_deployments
        WHERE account_id = $1 AND repo_id = $2 AND status = 'success' AND push_event_id IS NOT NULL
        ORDER BY environment, push_event_id DESC, id DESC`,
      [acc, repoId]);
    const branch = await defaultBranchOf(repoId);
    const pushId = branch ? await pushEventOf(repoId, branch, sha) : null;
    if (pushId != null) {
      await pool.query(
        `UPDATE git_links SET landed_at = COALESCE(landed_at, now()), landed_event_id = $4, updated_at = now()
          WHERE account_id = $1 AND record_id = $2 AND repo_id = $3 AND kind = 'commit' AND ref = $5
            AND (landed_event_id IS NULL OR landed_event_id > $4)`,
        [acc, recordId, repoId, pushId, sha]);
    }
    for (const dep of deps.rows) {
      // Окружение из схемы едет из своей ветки — ищем коммит в ней, а не в основной.
      const stageBranch = scheme ? branchOfEnvironment(scheme, repoId, dep.environment) : null;
      const landings = stageBranch ? await branchLandings(repoId, stageBranch, Number(dep.push_event_id)) : null;
      const at = landings ? landings.get(sha) ?? null : pushId;
      if (at == null || Number(dep.push_event_id) < at) continue;
      await pool.query(
        `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, deployment_id, sha, deployed_at, push_event_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (record_id, repo_id, environment) DO UPDATE
           SET deployment_id = EXCLUDED.deployment_id, sha = EXCLUDED.sha, deployed_at = EXCLUDED.deployed_at,
               push_event_id = EXCLUDED.push_event_id, link_ids = NULL, updated_at = now()
           WHERE git_record_deliveries.push_event_id IS NULL OR git_record_deliveries.push_event_id < EXCLUDED.push_event_id`,
        [acc, recordId, repoId, dep.environment, stageOf(dep.environment, dep.tier), dep.id, dep.sha, dep.status_changed_at,
          dep.push_event_id]);
      if (landings) {
        const { rows } = await pool.query<{ id: string }>(
          `SELECT id FROM git_links
            WHERE account_id = $1 AND record_id = $2 AND repo_id = $3
              AND ((kind = 'commit' AND EXISTS (SELECT 1 FROM unnest($4::text[]) s WHERE left(s, length(ref)) = ref))
                OR (kind = 'mr' AND state = 'merged' AND head_sha = ANY($4::text[])))`,
          [acc, recordId, repoId, [...landings.keys()]]);
        await saveDeliveredLinks(repoId, dep.environment, rows.map((r) => ({ recordId, linkId: Number(r.id) })));
      }
    }
  } catch (err) {
    // Стадия — дополнение к ссылке: её сбой не должен ронять «+ коммит».
    lg.warn({ err, recordId, repoId }, 'не удалось догнать стадию выкладки для новой ссылки');
  }
}

export interface DeliveryView {
  environment: string;
  /** prod, test, preprod или имя окружения: у проекта со схемой — вид её этапа. */
  stage: string;
  /** Этап схемы выкладки проекта; null — схемы нет или окружение в неё не входит. */
  stageId: number | null;
  repo: string;
  sha: string | null;
  url: string | null;
  deployedAt: string | null;
  failedSha: string | null;
  failedAt: string | null;
  /** Последняя попытка не прошла — на окружении осталась прежняя версия. */
  failedLast: boolean;
}

interface DeliveryRow {
  record_id: string;
  repo_id: string;
  environment: string;
  stage: string;
  sha: string | null;
  deployed_at: Date | null;
  failed_sha: string | null;
  failed_at: Date | null;
  provider: GitProvider;
  base_url: string;
  project_path: string;
}

const stageRank = (stage: string): number => (stage === 'prod' ? 0 : stage === 'test' ? 1 : 2);

/** Где выложен код записей: prod первым, затем test, затем остальные. Схемы — если уже прочитаны. */
export async function deliveriesOf(
  recordIds: readonly number[], known?: ReadonlyMap<number, DeployScheme>,
): Promise<Map<number, DeliveryView[]>> {
  const out = new Map<number, DeliveryView[]>();
  if (!recordIds.length) return out;
  const acc = await accountId();
  const { rows } = await pool.query<DeliveryRow>(
    `SELECT d.record_id, d.repo_id, d.environment, d.stage, d.sha, d.deployed_at, d.failed_sha, d.failed_at,
            r.provider, r.base_url, r.project_path
       FROM git_record_deliveries d JOIN git_repos r ON r.id = d.repo_id
      WHERE d.account_id = $1 AND d.record_id = ANY($2::bigint[])
      ORDER BY d.record_id, CASE d.stage WHEN 'prod' THEN 0 WHEN 'test' THEN 1 ELSE 2 END, d.environment`,
    [acc, [...recordIds]]);
  if (!rows.length) return out;
  // Вид этапа берём из схемы при чтении: поправили схему — все задачи сразу видят её.
  const schemes = known ?? await deploySchemesOfRecords([...new Set(rows.map((r) => Number(r.record_id)))]);
  for (const r of rows) {
    const scheme = schemes.get(Number(r.record_id));
    const stage = scheme?.stages[stageIndexByEnvironment(scheme, Number(r.repo_id), r.environment)];
    const loc = { provider: r.provider, baseUrl: r.base_url, projectPath: r.project_path };
    const view: DeliveryView = {
      environment: r.environment, stage: stage?.kind ?? r.stage, stageId: stage?.id ?? null, repo: r.project_path,
      sha: r.sha ? r.sha.slice(0, 10) : null,
      url: r.sha ? buildGitUrl(loc, 'commit', r.sha) : null,
      deployedAt: r.deployed_at?.toISOString() ?? null,
      failedSha: r.failed_sha ? r.failed_sha.slice(0, 10) : null,
      failedAt: r.failed_at?.toISOString() ?? null,
      failedLast: r.failed_at != null && (r.deployed_at == null || r.failed_at > r.deployed_at),
    };
    const id = Number(r.record_id);
    out.set(id, [...(out.get(id) ?? []), view]);
  }
  for (const id of schemes.keys()) out.get(id)?.sort((a, b) => stageRank(a.stage) - stageRank(b.stage));
  return out;
}
