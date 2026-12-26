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
import { i18n, t as tr } from '@/i18n';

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
  draft: i18n('черновик'), opened: i18n('на проверке'), merged: i18n('влит'), closed: i18n('закрыт без слияния'),
};
export const MR_TONE: Record<string, GitTone> = { merged: 'good', opened: 'info', draft: 'muted', closed: 'muted' };

const PIPELINE_SHORT: Record<string, string> = {
  success: i18n('прошёл'), failed: i18n('упал'), running: i18n('идёт'), pending: i18n('ждёт раннера'), created: i18n('создан'),
  canceled: i18n('отменён'), skipped: i18n('пропущен'), manual: i18n('ждёт запуска'),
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
    value: d.deployedAt ? tr('выложено {v0}', { v0: when(d.deployedAt) }) : '—',
    tone: d.deployedAt ? (d.stage === 'prod' ? 'good' : 'info') : 'muted',
    url: d.deployedAt ? d.url : null,
    title: d.deployedAt
      ? tr('Выложено в окружение {v0}{v1}', { v0: d.environment, v1: d.sha ? ` · ${d.sha}` : '' })
      : tr('В окружение {v0} код задачи ещё не выложен', { v0: d.environment }),
  };
  if (d.failedLast) {
    step.warn = tr('выкладка не прошла · {v0}', { v0: when(d.failedAt) });
    step.title = tr('Выкладка {v0} не прошла — на окружении осталась прежняя версия', { v0: d.failedSha ?? '' });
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
      title: tr('Этап «{v0}» ещё впереди: ветка {v1}', { v0: stage.name, v1: uniq(stage.targets.map((t) => t.branch)) })
        + tr(' → окружение {v0}', { v0: uniq(stage.targets.map((t) => t.environment)) }),
    };
  }
  const failed = deliveries.find((d) => d.failedLast);
  const step = { ...deliveryStep(newest, when), ...base };
  if (deliveries.length > 1) {
    step.title = deliveries.map((d) => `${repoShort(d.repo) || d.environment}: ${d.deployedAt ? tr('выложено {v0}', { v0: when(d.deployedAt) }) : tr('не выложено')}`).join(' · ');
  }
  if (failed && !step.warn) step.warn = tr('выкладка не прошла · {v0}', { v0: when(failed.failedAt) });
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
          key: 'branch', label: `${branchCount > 1 ? tr('ветка · {v0}', { v0: branchCount }) : tr('ветка')}${inRepo(branch.repo)}`, value: branch.name, tone: 'info',
          url: branch.url, title: tr('Ветка {v0} · {v1}', { v0: branch.name, v1: branch.repo }),
        }
      : { key: 'branch', label: tr('ветка'), value: '—', tone: 'muted', url: null, title: tr('Ветки с ключом задачи ещё нет — имя для неё ниже') },
    mr
      ? {
          key: 'mr', label: `MR !${mr.iid}${inRepo(mr.repo)}${mrCount > 1 ? tr(' · ещё {v0}', { v0: mrCount - 1 }) : ''}`,
          value: MR_STATE[mr.state ?? ''] ? tr(MR_STATE[mr.state ?? '']!) : '—', tone: MR_TONE[mr.state ?? ''] ?? 'muted', url: mr.url,
          title: `${mr.title}${mr.targetBranch ? ` → ${mr.targetBranch}` : ''} · ${mr.repo}`,
        }
      : { key: 'mr', label: 'MR', value: '—', tone: 'muted', url: null, title: tr('Merge request по задаче ещё не открыт') },
    pipeline
      ? {
          key: 'pipeline', label: tr('конвейер #{v0}', { v0: pipeline.id }), value: PIPELINE_SHORT[pipeline.status] ? tr(PIPELINE_SHORT[pipeline.status]!) : pipeline.status,
          tone: pipelineTone(pipeline.status), url: pipeline.url,
          title: `${pipelineTitle(pipeline.status)} · ${pipeline.ref} · ${when(pipeline.at)}`,
        }
      : { key: 'pipeline', label: tr('конвейер'), value: '—', tone: 'muted', url: null, title: tr('Пайплайн по коду задачи ещё не запускался') },
  ];
  const stages = git?.deployScheme?.stages ?? [];
  if (stages.length) {
    const own = stages.map((s) => stageStep(s, deliveries.filter((d) => d.stageId === s.id), when));
    // Окружения не из схемы не прячем: выкладка была. Прод остаётся концом пути.
    const extra = deliveries.filter((d) => !stages.some((s) => s.id === d.stageId)).map((d) => deliveryStep(d, when));
    own.splice(stages.at(-1)!.kind === 'prod' ? own.length - 1 : own.length, 0, ...extra);
    steps.push(...own);
  } else if (deliveries.length) steps.push(...deliveries.map((d) => deliveryStep(d, when)));
  else steps.push({ key: 'env', label: tr('окружения'), value: '—', tone: 'muted', url: null, title: tr('Код задачи ещё никуда не выложен') });
  return steps;
}

/** Сколько коммитов задачи уже в основной ветке — «в основной ветке: N». */
export function landedCount(git: RecordGit | null): number {
  return (git?.commits ?? []).filter((c) => c.landed).length;
}
