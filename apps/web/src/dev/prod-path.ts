/*
 * «Путь до прода» в карточке задачи (GitLab #337): ветка → MR → конвейер →
 * окружения одной цепочкой.
 *
 * Было: «Ветки и MR», «Конвейер» и выкладки — отдельными строками среди полей;
 * чтобы понять, докуда дошёл код, приходилось складывать их в голове.
 * Стало: шаги по порядку, у каждого — где он сейчас. Данные те же, что отдавал
 * сервер (RecordGit), здесь только порядок и подписи — шаблон лишь рисует.
 * Почему шаг без данных остаётся в цепочке прочерком: пропавший шаг читался бы
 * как «этого этапа у задачи нет», а не «до него ещё не дошло».
 *
 * У проекта со схемой выкладки (GitLab #383) вместо одного шага «окружения» —
 * все этапы схемы по порядку, и пройденные, и будущие.
 */
import type { DeployStage, GitDeliveryRef, RecordGit } from '../api';
import { pipelineTitle, pipelineTone, type GitTone } from './board-git';

export interface PathStep {
  key: string;
  /** Что за этап: «ветка», «MR !214», «конвейер #7», «test». */
  label: string;
  /** Где он сейчас; «—» — до этапа ещё не дошло. */
  value: string;
  tone: GitTone;
  url: string | null;
  title: string;
  /** Беда на этапе, которую нельзя спрятать за значением: упавшая выкладка. */
  warn?: string;
}

export const MR_STATE: Record<string, string> = {
  draft: 'черновик', opened: 'на проверке', merged: 'влит', closed: 'закрыт без слияния',
};
export const MR_TONE: Record<string, GitTone> = { merged: 'good', opened: 'info', draft: 'muted', closed: 'muted' };

const PIPELINE_SHORT: Record<string, string> = {
  success: 'прошёл', failed: 'упал', running: 'идёт', pending: 'ждёт раннера', created: 'создан',
  canceled: 'отменён', skipped: 'пропущен', manual: 'ждёт запуска',
};

/** «org/saas/saas_backend» → «saas_backend»: полный путь в шаг не помещается. */
export function repoShort(repo: string | null | undefined): string {
  return (repo ?? '').split('/').filter(Boolean).pop() ?? '';
}

/**
 * Код задачи лежит больше чем в одном репозитории.
 *
 * Подключённых репозиториев больше десяти, и задача нередко затрагивает два
 * (бэкенд и фронт). Цепочка показывает самую свежую ветку и самый свежий MR —
 * без имени репозитория «MR !12» не говорит, чей он. В задаче одного
 * репозитория имя было бы шумом, поэтому оно появляется только здесь.
 */
export function spansRepos(git: RecordGit | null): boolean {
  const repos = new Set<string>();
  for (const b of git?.branches ?? []) if (b.repo) repos.add(b.repo);
  for (const m of git?.mrs ?? []) if (m.repo) repos.add(m.repo);
  for (const c of git?.commits ?? []) if (c.repo) repos.add(c.repo);
  return repos.size > 1;
}

/** У задачи нет ни одной связи с кодом: цепочка целиком из прочерков. */
export function hasNoCode(git: RecordGit | null): boolean {
  return !git || (!git.commits.length && !git.mrs.length && !git.branches.length && !git.pipeline && !(git.deliveries?.length));
}

/** Самое свежее по времени события; сервер порядок не обещает. */
function latest<T extends { at: string }>(items: readonly T[]): T | null {
  let best: T | null = null;
  for (const item of items) if (!best || item.at > best.at) best = item;
  return best;
}

function deliveryStep(d: GitDeliveryRef, when: (iso: string | null) => string): PathStep {
  const step: PathStep = {
    key: `env-${d.environment}`,
    label: d.stage,
    value: d.deployedAt ? `выложено ${when(d.deployedAt)}` : '—',
    tone: d.deployedAt ? (d.stage === 'prod' ? 'good' : 'info') : 'muted',
    url: d.deployedAt ? d.url : null,
    title: d.deployedAt
      ? `Выложено в окружение ${d.environment}${d.sha ? ` · ${d.sha}` : ''}`
      : `В окружение ${d.environment} код задачи ещё не выложен`,
  };
  if (d.failedLast) {
    step.warn = `выкладка не прошла · ${when(d.failedAt)}`;
    step.title = `Выкладка ${d.failedSha ?? ''} не прошла — на окружении осталась прежняя версия`;
    if (!d.deployedAt) step.tone = 'bad';
  }
  return step;
}

const uniq = (items: string[]): string => [...new Set(items)].join(', ');

/** Этап схемы: выкладок у него бывает несколько — по одной на репозиторий задачи. */
function stageStep(stage: DeployStage, deliveries: readonly GitDeliveryRef[], when: (iso: string | null) => string): PathStep {
  const base = { key: `stage-${stage.id}`, label: stage.name };
  const at = (d: GitDeliveryRef): string => d.deployedAt ?? '';
  const newest = [...deliveries].sort((a, b) => at(b).localeCompare(at(a)))[0];
  if (!newest) {
    return {
      ...base, value: '—', tone: 'muted', url: null,
      title: `Этап «${stage.name}» ещё впереди: ветка ${uniq(stage.targets.map((t) => t.branch))}`
        + ` → окружение ${uniq(stage.targets.map((t) => t.environment))}`,
    };
  }
  const failed = deliveries.find((d) => d.failedLast);
  const step = { ...deliveryStep(newest, when), ...base };
  if (deliveries.length > 1) {
    step.title = deliveries.map((d) => `${repoShort(d.repo) || d.environment}: ${d.deployedAt ? `выложено ${when(d.deployedAt)}` : 'не выложено'}`).join(' · ');
  }
  if (failed && !step.warn) step.warn = `выкладка не прошла · ${when(failed.failedAt)}`;
  return step;
}

/**
 * Шаги пути. `when` — как показать время: формат даты живёт в компоненте, а
 * не здесь, чтобы функция не зависела от часового пояса машины.
 */
export function prodPath(git: RecordGit | null, when: (iso: string | null) => string): PathStep[] {
  const branch = latest(git?.branches ?? []);
  const mr = latest(git?.mrs ?? []);
  const pipeline = git?.pipeline ?? null;
  // Прод — конец пути, поэтому он последний, что бы ни отдал сервер.
  const deliveries = [...(git?.deliveries ?? [])].sort((a, b) => Number(a.stage === 'prod') - Number(b.stage === 'prod'));
  const branchCount = git?.branches.length ?? 0;
  const mrCount = git?.mrs.length ?? 0;
  const many = spansRepos(git);
  const inRepo = (repo: string): string => (many && repoShort(repo) ? ` · ${repoShort(repo)}` : '');

  const steps: PathStep[] = [
    branch
      ? {
          key: 'branch', label: `${branchCount > 1 ? `ветка · ${branchCount}` : 'ветка'}${inRepo(branch.repo)}`, value: branch.name, tone: 'info',
          url: branch.url, title: `Ветка ${branch.name} · ${branch.repo}`,
        }
      : { key: 'branch', label: 'ветка', value: '—', tone: 'muted', url: null, title: 'Ветки с ключом задачи ещё нет — имя для неё ниже' },
    mr
      ? {
          key: 'mr', label: `MR !${mr.iid}${inRepo(mr.repo)}${mrCount > 1 ? ` · ещё ${mrCount - 1}` : ''}`,
          value: MR_STATE[mr.state ?? ''] ?? '—', tone: MR_TONE[mr.state ?? ''] ?? 'muted', url: mr.url,
          title: `${mr.title}${mr.targetBranch ? ` → ${mr.targetBranch}` : ''} · ${mr.repo}`,
        }
      : { key: 'mr', label: 'MR', value: '—', tone: 'muted', url: null, title: 'Merge request по задаче ещё не открыт' },
    pipeline
      ? {
          key: 'pipeline', label: `конвейер #${pipeline.id}`, value: PIPELINE_SHORT[pipeline.status] ?? pipeline.status,
          tone: pipelineTone(pipeline.status), url: pipeline.url,
          title: `${pipelineTitle(pipeline.status)} · ${pipeline.ref} · ${when(pipeline.at)}`,
        }
      : { key: 'pipeline', label: 'конвейер', value: '—', tone: 'muted', url: null, title: 'Пайплайн по коду задачи ещё не запускался' },
  ];
  const stages = git?.deployScheme?.stages ?? [];
  if (stages.length) {
    const own = stages.map((s) => stageStep(s, deliveries.filter((d) => d.stageId === s.id), when));
    // Окружения не из схемы не прячем: выкладка была. Прод остаётся концом пути.
    const extra = deliveries.filter((d) => !stages.some((s) => s.id === d.stageId)).map((d) => deliveryStep(d, when));
    own.splice(stages.at(-1)!.kind === 'prod' ? own.length - 1 : own.length, 0, ...extra);
    steps.push(...own);
  } else if (deliveries.length) steps.push(...deliveries.map((d) => deliveryStep(d, when)));
  else steps.push({ key: 'env', label: 'окружения', value: '—', tone: 'muted', url: null, title: 'Код задачи ещё никуда не выложен' });
  return steps;
}

/** Сколько коммитов задачи уже в основной ветке — «в основной ветке: N». */
export function landedCount(git: RecordGit | null): number {
  return (git?.commits ?? []).filter((c) => c.landed).length;
}
