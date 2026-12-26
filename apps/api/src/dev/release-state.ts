// Доехал ли код задачи до последнего этапа схемы выкладки (GitLab #384).
//
// Один ответ на два вопроса: есть ли основание для «Готово» («код на проде с …») и
// предупреждать ли, что задачу закрывают раньше времени. Считает сервер, чтобы
// карточка, доска, список и лента говорили одно и то же. Статус отсюда не меняется:
// «Готово» ставит человек.
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import type { MrState } from '../git/links.js';
import { deploySchemesOfRecords } from './deploy-scheme.js';
import { stageIndexByEnvironment, type DeployScheme, type StageKind } from './deploy-scheme-rules.js';

export interface ReleaseState {
  /** Последний этап схемы — до него должен доехать код. */
  stage: string;
  kind: StageKind;
  /** Весь код задачи там. */
  live: boolean;
  /** Есть основание для «Готово»: код там, и работа объявлена законченной. */
  ready: boolean;
  /** С какого времени весь код на последнем этапе. */
  since: string | null;
  /** Докуда дошёл код, если до последнего этапа ещё нет; null — никуда не выложен. */
  reached: string | null;
}

export interface CodeLink {
  id: number;
  repoId: number;
  kind: 'commit' | 'branch' | 'mr';
  state: MrState | null;
  resolving: boolean;
  createdAt: Date;
  /** Событие, которым код попал в основную ветку; нет — не попал или отметки не осталось. */
  landedEventId?: number | null;
}

export interface CodeDelivery {
  repoId: number;
  environment: string;
  deployedAt: Date | null;
  failedAt: Date | null;
  /** Какие связи выложены; null — выкладка старше миграции 0330 или у проекта тогда не было схемы. */
  linkIds: readonly number[] | null;
  /** Событие, которым приехал выложенный код; 0 или нет — push в журнале не нашёлся. */
  pushEventId?: number | null;
  /** После этой выкладки на окружение вернули более старую версию. */
  rolledBack: boolean;
}

type Delivered = CodeDelivery & { deployedAt: Date };

/**
 * Какой код задачи обязан быть на последнем этапе: влитые MR, последний коммит и всё,
 * что уже выкладывали на этапы до него. Остальные коммиты не требуем: после rebase в
 * задаче остаются хеши, которых нет ни в одной ветке.
 */
function requiredLinks(links: readonly CodeLink[], earlier: ReadonlySet<number>): CodeLink[] {
  const commits = links.filter((l) => l.kind === 'commit');
  const newest = [...commits].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)[0];
  return links.filter((l) => (l.kind === 'mr' ? l.state === 'merged' : l.kind === 'commit' && (l === newest || earlier.has(l.id))));
}

/**
 * Привезла ли выкладка эту связь. Состав записан — верим ему. Нет — сравниваем места в журнале
 * событий, как coveredRecords, когда отмечала выкладку: она началась не раньше, чем код попал в
 * основную ветку. Время связи — последнее средство: это когда о коде узнала ERP, и вебхук,
 * пришедший позже выкладки, выглядел бы кодом, который не доехал (GitLab #386).
 */
function carried(d: Delivered, l: CodeLink): boolean {
  if (d.linkIds) return d.linkIds.includes(l.id);
  if (d.pushEventId && l.landedEventId != null) return l.landedEventId <= d.pushEventId;
  return l.createdAt <= d.deployedAt;
}

/** null — у задачи нет кода: ни ветки, ни коммита, ни живого MR. Закрывается без вопросов. */
export function releaseStateOf(
  scheme: DeployScheme, links: readonly CodeLink[], deliveries: readonly CodeDelivery[],
): ReleaseState | null {
  const code = links.filter((l) => !(l.kind === 'mr' && l.state === 'closed'));
  const last = scheme.stages.at(-1);
  if (!code.length || !last) return null;

  const stageOf = (d: CodeDelivery): number => stageIndexByEnvironment(scheme, d.repoId, d.environment);
  const done = deliveries.filter((d): d is Delivered => d.deployedAt != null && !d.rolledBack);
  const final = done.filter((d) => stageOf(d) === scheme.stages.length - 1 && !(d.failedAt && d.failedAt > d.deployedAt));
  const earlier = done.filter((d) => stageOf(d) >= 0 && stageOf(d) < scheme.stages.length - 1);
  const earlierIds = new Set(earlier.flatMap((d) => d.linkIds ?? []));

  const open = code.some((l) => l.kind === 'mr' && (l.state === 'draft' || l.state === 'opened'));
  const repos = new Set(code.filter((l) => l.kind !== 'branch').map((l) => l.repoId));
  const isThere = (l: CodeLink): boolean => final.some((d) => d.repoId === l.repoId && carried(d, l));
  const live = !open && repos.size > 0 && [...repos].every((repoId) => {
    const need = requiredLinks(code.filter((l) => l.repoId === repoId), earlierIds);
    return need.length > 0 && need.every(isThere);
  });
  // То же правило, что isWorkFinished (git/links.ts): простое упоминание — ещё не «готово».
  const finished = !open && code.some((l) => l.resolving && (l.kind === 'commit' || l.state === 'merged'));
  const furthest = Math.max(-1, ...earlier.map(stageOf));
  return {
    stage: last.name, kind: last.kind, live, ready: live && finished,
    since: live ? new Date(Math.max(...final.filter((d) => repos.has(d.repoId)).map((d) => d.deployedAt.getTime()))).toISOString() : null,
    reached: live ? null : scheme.stages[furthest]?.name ?? null,
  };
}

/** Состояние по задачам; нет в карте — у проекта нет схемы или у задачи нет кода. */
export async function releaseStates(
  recordIds: readonly number[], known?: ReadonlyMap<number, DeployScheme>, db: Db = pool,
): Promise<Map<number, ReleaseState>> {
  const out = new Map<number, ReleaseState>();
  const schemes = known ?? await deploySchemesOfRecords(recordIds, db);
  const ids = recordIds.filter((id) => schemes.has(id));
  if (!ids.length) return out;
  const acc = await accountId();
  const links = await db.query<{
    record_id: string; id: string; repo_id: string; kind: CodeLink['kind']; state: MrState | null; resolving: boolean; created_at: Date;
    landed_event_id: string | null;
  }>(
    // Коммит слияния своей отметки не имеет, когда push пришёл раньше события MR: берём её у MR.
    `SELECT l.record_id, l.id, l.repo_id, l.kind, l.state, l.resolving, l.created_at,
            COALESCE(l.landed_event_id, m.landed_event_id) AS landed_event_id
       FROM git_links l
       LEFT JOIN LATERAL (
         SELECT min(x.landed_event_id) AS landed_event_id FROM git_links x
          WHERE l.kind = 'commit' AND x.account_id = l.account_id AND x.record_id = l.record_id AND x.repo_id = l.repo_id
            AND x.kind = 'mr' AND x.state = 'merged' AND left(x.head_sha, length(l.ref)) = l.ref) m ON true
      WHERE l.account_id = $1 AND l.record_id = ANY($2::bigint[])`, [acc, ids]);
  if (!links.rows.length) return out;
  const deliveries = await db.query<{
    record_id: string; repo_id: string; environment: string; deployed_at: Date | null; failed_at: Date | null;
    link_ids: Array<string | number> | null; push_event_id: string | null; rolled_back: boolean;
  }>(
    `SELECT d.record_id, d.repo_id, d.environment, d.deployed_at, d.failed_at, d.link_ids, d.push_event_id,
            COALESCE(now_on.push_event_id < d.push_event_id, false) AS rolled_back
       FROM git_record_deliveries d
       LEFT JOIN LATERAL (
         SELECT p.push_event_id FROM git_deployments p
          WHERE p.account_id = $1 AND p.repo_id = d.repo_id AND p.environment = d.environment AND p.status = 'success'
          ORDER BY p.status_changed_at DESC NULLS LAST, p.id DESC LIMIT 1) now_on ON true
      WHERE d.account_id = $1 AND d.record_id = ANY($2::bigint[])`, [acc, ids]);
  const group = <R extends { record_id: string }, T>(rows: readonly R[], view: (r: R) => T): Map<number, T[]> => {
    const map = new Map<number, T[]>();
    for (const r of rows) map.set(Number(r.record_id), [...(map.get(Number(r.record_id)) ?? []), view(r)]);
    return map;
  };
  const linksOf = group(links.rows, (r): CodeLink => ({
    id: Number(r.id), repoId: Number(r.repo_id), kind: r.kind, state: r.state, resolving: r.resolving !== false, createdAt: r.created_at,
    landedEventId: r.landed_event_id == null ? null : Number(r.landed_event_id),
  }));
  const deliveriesOf = group(deliveries.rows, (r): CodeDelivery => ({
    repoId: Number(r.repo_id), environment: r.environment, deployedAt: r.deployed_at, failedAt: r.failed_at,
    linkIds: r.link_ids?.map(Number) ?? null, pushEventId: r.push_event_id == null ? null : Number(r.push_event_id), rolledBack: r.rolled_back,
  }));
  for (const id of ids) {
    const state = releaseStateOf(schemes.get(id)!, linksOf.get(id) ?? [], deliveriesOf.get(id) ?? []);
    if (state) out.set(id, state);
  }
  return out;
}
