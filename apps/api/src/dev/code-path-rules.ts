// «Код и выкладка» (GitLab #394): из событий GitLab — где сейчас код. Чистые правила без базы.
//
// Своей таблицы веток и MR нет: задача помнит только свои, а код без ключа виден лишь
// в журнале событий (git_events). Поэтому состояние восстанавливаем по журналу: последний
// push ветки, последнее событие MR. Удаление ветки — тоже push, с нулевым хешем.
import type { MrState } from '../git/links.js';

const ZERO_SHA = /^0*$/;

export interface PushRow {
  id: number;
  repoId: number;
  branch: string;
  before: string | null;
  after: string | null;
  userName: string | null;
  headTitle: string | null;
  /** Сколько коммитов в push-е на самом деле: в событие GitLab кладёт не больше 20. */
  total: number | null;
  shas: readonly string[];
  at: Date;
}

export interface BranchState {
  repoId: number;
  name: string;
  headSha: string;
  headTitle: string;
  author: string | null;
  firstPushAt: Date;
  lastPushAt: Date;
  /** Коммиты, которые впервые появились в этой ветке, а не приехали в неё слиянием. */
  ownShas: string[];
  /** Журнал видел не все коммиты: «4» значит «не меньше четырёх». */
  moreCommits: boolean;
}

/** Ключ ветки, MR или сборки: имена и номера повторяются в разных репозиториях. */
export const refKey = (repoId: number, ref: string | number): string => `${repoId}:${ref}`;

/**
 * Живые ветки репозиториев. Коммит считаем работой той ветки, где журнал увидел его
 * первым: в ветку регулярно вливают основную, и без этого правила чужие коммиты
 * привязали бы к ней чужие задачи.
 */
export function liveBranches(pushes: readonly PushRow[]): Map<string, BranchState> {
  const out = new Map<string, BranchState>();
  const seen = new Set<string>();
  for (const p of [...pushes].sort((a, b) => a.id - b.id)) {
    const key = refKey(p.repoId, p.branch);
    const head = p.after?.toLowerCase() ?? '';
    if (ZERO_SHA.test(head)) { out.delete(key); continue; }
    if (p.before != null && ZERO_SHA.test(p.before)) out.delete(key);
    const own = [...new Set([...p.shas.map((s) => s.toLowerCase()), head])].filter((sha) => !seen.has(refKey(p.repoId, sha)));
    for (const sha of own) seen.add(refKey(p.repoId, sha));
    const prev = out.get(key);
    out.set(key, {
      repoId: p.repoId, name: p.branch, headSha: head, headTitle: p.headTitle ?? prev?.headTitle ?? '',
      author: p.userName ?? prev?.author ?? null,
      firstPushAt: prev?.firstPushAt ?? p.at, lastPushAt: p.at,
      ownShas: [...(prev?.ownShas ?? []), ...own],
      moreCommits: (prev?.moreCommits ?? false) || (p.total ?? 0) > p.shas.length,
    });
  }
  return out;
}

export interface MrRow {
  id: number;
  repoId: number;
  iid: number;
  title: string | null;
  state: string | null;
  action: string | null;
  draft: boolean;
  source: string | null;
  target: string | null;
  mergeSha: string | null;
  squashSha: string | null;
  headSha: string | null;
  headTitle: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  userName: string | null;
  reviewers: readonly string[];
  at: Date;
}

export interface MrView {
  repoId: number;
  iid: number;
  title: string;
  state: MrState;
  source: string;
  target: string;
  /** Кто открыл; null — журнал моложе MR. */
  author: string | null;
  reviewers: readonly string[];
  headSha: string | null;
  headTitle: string;
  /** Хеши, под которыми MR виден в целевой ветке после слияния. */
  landedShas: string[];
  createdAt: Date;
  /** С какого времени MR в нынешнем состоянии: у открытого — сколько ждёт ревью. */
  since: Date;
}

const when = (raw: string | null, fallback: Date): Date => {
  const t = raw ? Date.parse(raw) : NaN;
  return Number.isNaN(t) ? fallback : new Date(t);
};

function stateOf(r: MrRow): MrState {
  if (r.state === 'merged' || r.action === 'merge') return 'merged';
  if (r.state === 'closed' || r.action === 'close') return 'closed';
  return r.draft ? 'draft' : 'opened';
}

/** Нынешнее состояние каждого MR. События приходят и не по порядку — решает время самого MR. */
export function currentMrs(rows: readonly MrRow[]): Map<string, MrView> {
  const groups = new Map<string, MrRow[]>();
  for (const r of rows) {
    const key = refKey(r.repoId, r.iid);
    const list = groups.get(key);
    if (list) list.push(r); else groups.set(key, [r]);
  }
  const out = new Map<string, MrView>();
  for (const [key, list] of groups) {
    const events = list
      .map((r) => ({ r, state: stateOf(r), at: when(r.updatedAt, r.at) }))
      .sort((a, b) => a.at.getTime() - b.at.getTime() || a.r.id - b.r.id);
    // Влитый MR заново не открывают: запоздавшее «открыт» его не оживляет.
    const last = events.find((e) => e.state === 'merged') ?? events.at(-1)!;
    const first = events[0]!;
    const createdAt = when(last.r.createdAt, first.at);
    let since = last.at;
    for (let i = events.indexOf(last); i >= 0 && events[i]!.state === last.state; i--) {
      since = i === 0 ? (last.state === 'merged' || last.state === 'closed' ? events[i]!.at : createdAt) : events[i]!.at;
    }
    const sha = (s: string | null): string[] => (s && !ZERO_SHA.test(s) ? [s.toLowerCase()] : []);
    out.set(key, {
      repoId: last.r.repoId, iid: last.r.iid, title: last.r.title ?? '', state: last.state,
      source: last.r.source ?? '', target: last.r.target ?? '',
      author: events.find((e) => e.r.action === 'open')?.r.userName ?? null,
      reviewers: last.r.reviewers, headSha: sha(last.r.headSha)[0] ?? null, headTitle: last.r.headTitle ?? '',
      landedShas: [...sha(last.r.mergeSha), ...sha(last.r.squashSha), ...sha(last.r.headSha)],
      createdAt, since,
    });
  }
  return out;
}

export interface DeployRow {
  id: number;
  repoId: number;
  environment: string;
  tier: string;
  status: string;
  sha: string;
  ref: string;
  pushEventId: number | null;
  at: Date;
}

export interface DeployView extends DeployRow {
  /** На окружение вернули код старее, чем там был. */
  rollback: boolean;
}

/**
 * Откат GitLab отдельным событием не шлёт: это обычная удачная выкладка старого коммита.
 * Узнаём по журналу: коммит приехал в ветку раньше, чем тот, что стоял до неё.
 */
export function withRollbacks(rows: readonly DeployRow[]): DeployView[] {
  const current = new Map<string, number>();
  const out: DeployView[] = [];
  for (const d of [...rows].sort((a, b) => a.at.getTime() - b.at.getTime() || a.id - b.id)) {
    const key = refKey(d.repoId, d.environment);
    const prev = current.get(key);
    const ok = d.status === 'success';
    out.push({ ...d, rollback: ok && d.pushEventId != null && prev != null && d.pushEventId < prev });
    if (ok && d.pushEventId != null) current.set(key, d.pushEventId);
  }
  return out.reverse();
}

/** Хеши, которые приехали в ветку этапа после выложенного push-а: их на окружении ещё нет. */
export function shasAfter(pushes: readonly PushRow[], repoId: number, branch: string, deployedPushId: number): Set<string> {
  const out = new Set<string>();
  for (const p of pushes) {
    if (p.repoId !== repoId || p.branch !== branch || p.id <= deployedPushId) continue;
    for (const sha of [...p.shas, p.after ?? '']) if (!ZERO_SHA.test(sha)) out.add(sha.toLowerCase());
  }
  return out;
}

const ACTIVE = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running']);
/** Сборка ещё не кончилась. «manual» сюда не входит: она ждёт человека, а не раннера. */
export const isActiveBuild = (status: string): boolean => ACTIVE.has(status);

/** Дольше суток сборки не идут: событие об итоге потерялось, очередью это не считаем. */
const BUILD_LOST_MS = 24 * 3_600_000;
export const isLostBuild = (status: string, at: Date, now: Date): boolean =>
  isActiveBuild(status) && now.getTime() - at.getTime() > BUILD_LOST_MS;

/**
 * Кому виден код. Решают задачи, к которым он привязан явно (ключ в ветке или MR), и
 * только без них — задачи его коммитов. Код без единой задачи — тем, кто ведёт проект.
 * Привязан только к закрытым для человека задачам — не виден, и «без задачи» не назван.
 */
export function codeAccess(
  explicit: readonly number[], byCommits: readonly number[], visible: { has(id: number): boolean }, managesCode: boolean,
): { shown: boolean; orphan: boolean; tasks: number[] } {
  const all = [...new Set([...explicit, ...byCommits])];
  if (!all.length) return { shown: managesCode, orphan: true, tasks: [] };
  const decides = explicit.length ? explicit : byCommits;
  if (!decides.some((id) => visible.has(id))) return { shown: false, orphan: false, tasks: [] };
  return { shown: true, orphan: false, tasks: all.filter((id) => visible.has(id)) };
}

/** Среднее в часах; null — считать не из чего. */
export function averageHours(spans: ReadonlyArray<readonly [Date, Date]>): number | null {
  const ms = spans.map(([from, to]) => to.getTime() - from.getTime()).filter((x) => x >= 0);
  return ms.length ? Math.round((ms.reduce((a, b) => a + b, 0) / ms.length / 3_600_000) * 10) / 10 : null;
}
