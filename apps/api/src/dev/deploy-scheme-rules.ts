// Правила схемы выкладки проекта (GitLab #383) — без обращений к базе.
//
// Схема отвечает на два вопроса: через какие этапы идёт код проекта и какое
// событие GitLab считать «На проверке». «Готово» схема не ставит никогда: выкладка
// на последний этап — только основание, закрывает задачу человек.
import type { MrState } from '../git/links.js';
import { t as tr } from '@avateam/shared';

export const STAGE_KINDS = ['test', 'preprod', 'prod'] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

/**
 * Что считать «На проверке»: opened — MR открыт или влит куда угодно (так живут
 * проекты без схемы), merged — влит в ветку этапа, deployed — выложен на этап.
 */
export const REVIEW_ON = ['opened', 'merged', 'deployed'] as const;
export type ReviewOn = (typeof REVIEW_ON)[number];

export const MAX_STAGES = 6;
const MAX_TARGETS = 50;

export interface DeployTarget {
  /** null — для всех репозиториев проекта. */
  repoId: number | null;
  branch: string;
  environment: string;
}

export interface DeployStageInput {
  /** Номер существующего этапа; null — новый. */
  id: number | null;
  name: string;
  kind: StageKind;
  targets: DeployTarget[];
}
export interface DeployStage extends DeployStageInput { id: number }

export interface DeploySchemeInput {
  enabled: boolean;
  reviewOn: ReviewOn;
  stages: DeployStageInput[];
}
export interface DeployScheme extends DeploySchemeInput { stages: DeployStage[] }

const IN_PROGRESS = 'in_progress';
const REVIEW = 'review';

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

function text(value: unknown, max: number, label: string): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw badRequest(tr('{v0}: заполните поле', { v0: label }));
  if (s.length > max) throw badRequest(tr('{v0}: не длиннее {v1} знаков', { v0: label, v1: max }));
  return s;
}

const positiveInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** Проверить и привести схему из запроса. Ошибка говорит, какой этап поправить. */
export function normalizeDeployScheme(raw: unknown): DeploySchemeInput {
  if (!raw || typeof raw !== 'object') throw badRequest('Неверная схема выкладки');
  const o = raw as Record<string, unknown>;
  const enabled = o.enabled !== false;
  const reviewOn = o.reviewOn ?? 'merged';
  if (!REVIEW_ON.includes(reviewOn as ReviewOn)) throw badRequest('Неизвестное правило «На проверке»');
  if (!Array.isArray(o.stages)) throw badRequest('Неверный список этапов');
  if (o.stages.length > MAX_STAGES) throw badRequest(tr('Этапов не больше {v0}', { v0: MAX_STAGES }));
  if (enabled && !o.stages.length) throw badRequest('Добавьте хотя бы один этап');

  const ids = new Set<number>();
  const places = new Set<string>();
  const stages = o.stages.map((item: unknown, index): DeployStageInput => {
    const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = text(s.name, 40, `Этап ${index + 1}, название`);
    if (!STAGE_KINDS.includes(s.kind as StageKind)) throw badRequest(tr('Этап «{v0}»: неизвестный вид', { v0: name }));
    const id = s.id ?? null;
    if (id !== null) {
      if (!positiveInt(id) || ids.has(id)) throw badRequest(tr('Этап «{v0}»: неверный номер', { v0: name }));
      ids.add(id);
    }
    const rawTargets = Array.isArray(s.targets) ? s.targets : [];
    if (!rawTargets.length) throw badRequest(tr('Этап «{v0}»: укажите ветку и окружение', { v0: name }));
    if (rawTargets.length > MAX_TARGETS) throw badRequest(tr('Этап «{v0}»: слишком много репозиториев', { v0: name }));
    const repos = new Set<number | null>();
    const targets = rawTargets.map((rawTarget: unknown): DeployTarget => {
      const t = (rawTarget && typeof rawTarget === 'object' ? rawTarget : {}) as Record<string, unknown>;
      const repoId = t.repoId ?? null;
      if (repoId !== null && !positiveInt(repoId)) throw badRequest(tr('Этап «{v0}»: неверный репозиторий', { v0: name }));
      if (repos.has(repoId)) throw badRequest(tr('Этап «{v0}»: репозиторий указан дважды', { v0: name }));
      repos.add(repoId);
      const target = {
        repoId, branch: text(t.branch, 250, `Этап «${name}», ветка`),
        environment: text(t.environment, 100, `Этап «${name}», окружение`),
      };
      // Одно окружение у двух этапов: выкладка не знала бы, какой из них настал.
      const place = `${repoId ?? ''}|${target.environment.toLowerCase()}`;
      if (places.has(place)) throw badRequest(tr('Окружение {v0} указано у двух этапов', { v0: target.environment }));
      places.add(place);
      return target;
    });
    return { id, name, kind: s.kind as StageKind, targets };
  });
  if (stages.some((s, i) => s.kind === 'prod' && i < stages.length - 1)) {
    throw badRequest('Прод — последний этап, и он один');
  }
  return { enabled, reviewOn: reviewOn as ReviewOn, stages };
}

/** Ветка и окружение этапа для репозитория: своя строка главнее общей. */
export function targetFor(stage: DeployStageInput, repoId: number): DeployTarget | null {
  return stage.targets.find((t) => t.repoId === repoId) ?? stage.targets.find((t) => t.repoId === null) ?? null;
}

/**
 * Репозитории, для которых у какого-то этапа нет ветки и окружения. Чужую схему с такими
 * пробелами не наследуют: код этих репозиториев не дошёл бы ни до «На проверке», ни до прода.
 */
export function uncoveredRepos(scheme: DeploySchemeInput, repoIds: readonly number[]): number[] {
  return repoIds.filter((id) => scheme.stages.some((s) => targetFor(s, id) === null));
}

/** Этап, которому принадлежит окружение репозитория; -1 — окружения в схеме нет. */
export function stageIndexByEnvironment(scheme: DeploySchemeInput, repoId: number, environment: string): number {
  const env = environment.trim().toLowerCase();
  return scheme.stages.findIndex((s) => targetFor(s, repoId)?.environment.toLowerCase() === env);
}

/** Ветка этапа, которому принадлежит окружение; null — окружения в схеме нет. */
export function branchOfEnvironment(scheme: DeployScheme, repoId: number, environment: string): string | null {
  const stage = scheme.stages[stageIndexByEnvironment(scheme, repoId, environment)];
  return (stage && targetFor(stage, repoId)?.branch) ?? null;
}

/** Первый этап, который выкладывается из ветки; -1 — ветка не из схемы. */
export function stageIndexByBranch(scheme: DeploySchemeInput, repoId: number, branch: string | null | undefined): number {
  if (!branch) return -1;
  return scheme.stages.findIndex((s) => targetFor(s, repoId)?.branch === branch);
}

/** Все ветки этапов: слияние из такой ветки — выпуск, он везёт уже сделанную работу. */
export function stageBranches(scheme: DeploySchemeInput): string[] {
  return [...new Set(scheme.stages.flatMap((s) => s.targets.map((t) => t.branch)))];
}

/** Коммит слияния ветки этапа («Merge branch 'dev' into 'main'»): в нём повторён заголовок выпуска. */
export function isReleaseCommit(scheme: DeploySchemeInput, title: string): boolean {
  return stageBranches(scheme).some((b) => title.startsWith(`Merge branch '${b}'`));
}

/** Куда двигает задачу закрывающий MR; null — не двигать. */
export function mrStatusByScheme(
  scheme: DeploySchemeInput, repoId: number, state: MrState, targetBranch: string | null | undefined,
): string | null {
  if (state === 'closed') return null;
  if (state === 'draft') return IN_PROGRESS;
  if (scheme.reviewOn === 'opened') return REVIEW;
  if (scheme.reviewOn === 'merged' && state === 'merged' && stageIndexByBranch(scheme, repoId, targetBranch) >= 0) return REVIEW;
  return IN_PROGRESS;
}

/** Куда двигает задачу коммит с «fixes» / «закрывает», приехавший в ветку. */
export function commitStatusByScheme(scheme: DeploySchemeInput, repoId: number, branch: string): string {
  if (scheme.reviewOn === 'opened') return REVIEW;
  return scheme.reviewOn === 'merged' && stageIndexByBranch(scheme, repoId, branch) >= 0 ? REVIEW : IN_PROGRESS;
}

/** Выкладка на этап делает задачу «На проверке» только по этому правилу. */
export function reviewOnDeploy(scheme: DeploySchemeInput, repoId: number, environment: string): boolean {
  return scheme.reviewOn === 'deployed' && stageIndexByEnvironment(scheme, repoId, environment) >= 0;
}

export interface BranchPush {
  /** Номер события в журнале. */
  id: number;
  /** Голова ветки после push-а. */
  after: string;
  shas: readonly string[];
  /** Этим push-ем ветку создали: что было под тем же именем раньше — другая ветка. */
  created?: boolean;
}

/** Влитый MR: вместе с коммитом слияния в целевую ветку приехала голова исходной. */
export interface MergeFact { mergeSha: string; headSha: string }

/**
 * Каким push-ем каждый коммит приехал в ветку `target`.
 *
 * GitLab кладёт в событие push не больше 20 коммитов, а выпуск одним MR несёт работу
 * многих задач. Поэтому идём по журналу: если в ветку попала голова другой ветки
 * после какого-то её push-а, попало и всё, что приехало туда до него, — и так
 * дальше, от прода через тест до веток задач. Через какую ветку собрали выпуск
 * (тест, dev, release/…), значения не имеет.
 */
export function landingsOf(
  target: string, pushes: ReadonlyMap<string, readonly BranchPush[]>, merges: readonly MergeFact[] = [], upTo = Infinity,
): Map<string, number> {
  const out = new Map<string, number>();
  let changed = false;
  const put = (sha: string, id: number): void => {
    const prev = out.get(sha);
    if (sha && (prev == null || id < prev)) { out.set(sha, id); changed = true; }
  };
  const putPush = (p: BranchPush, id: number): void => {
    for (const sha of p.shas) put(sha, id);
    put(p.after, id);
  };
  for (const p of pushes.get(target) ?? []) if (p.id <= upTo) putPush(p, p.id);
  const others = [...pushes].filter(([branch]) => branch !== target).map(([, list]) => [...list].sort((a, b) => b.id - a.id));
  do {
    changed = false;
    for (const m of merges) {
      const landed = out.get(m.mergeSha);
      if (landed != null) put(m.headSha, landed);
    }
    for (const list of others) {
      let landed = Infinity;
      for (const p of list) {
        const own = out.get(p.after);
        // Раньше, чем в свою ветку, голова приехать не могла: значит ветку просто
        // сбросили на целевую, и её прежние коммиты туда не попадали.
        if (own != null && own > p.id) landed = Math.min(landed, own);
        if (landed !== Infinity) putPush(p, landed);
        if (p.created) landed = Infinity;
      }
    }
  } while (changed);
  return out;
}

/**
 * Статус → значение колонки доски (board_columns.stage). Названия колонок у каждой
 * команды свои, поэтому автоматика смотрит только на значение. «Ожидание» — та же
 * работа, только стоит: карточку оттуда не выдёргиваем.
 */
const STAGES_OF_STATUS: Readonly<Record<string, readonly string[]>> = {
  new: ['backlog'], in_progress: ['active', 'waiting'], review: ['review'], done: ['done'], cancelled: ['cancelled'],
};
export const columnStagesOf = (statusKey: string): readonly string[] => STAGES_OF_STATUS[statusKey] ?? [];

const STAGE_RANK: Readonly<Record<string, number>> = { backlog: 0, active: 1, waiting: 1, review: 2, done: 3, cancelled: 3 };

/** Колонка значит шаг дальше, чем статус, который ставит событие: карточку туда поставил человек. */
export function columnIsPast(columnStage: string | null, statusKey: string): boolean {
  const have = STAGE_RANK[columnStage ?? ''];
  const want = STAGE_RANK[columnStagesOf(statusKey)[0] ?? ''];
  return have != null && want != null && have > want;
}
