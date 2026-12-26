// Схема выкладки проекта (GitLab #383): подписи, заготовки и проверка формы.
// Те же правила проверяет сервер (apps/api/src/dev/deploy-scheme-rules.ts).
import type {
  DeployReviewOn, DeployScheme, DeploySchemeImpact, DeploySchemeSettings, DeployStage, DeployStageKind, DeployTarget, ProductRef,
} from '../api/boards';
import { i18n, t as tr } from '@/i18n';

export const STAGE_KIND_OPTIONS: ReadonlyArray<{ value: DeployStageKind; label: string }> = [
  { value: 'test', label: i18n('Тест') },
  { value: 'preprod', label: i18n('Предпрод') },
  { value: 'prod', label: i18n('Прод') },
];

export const MAX_STAGES = 6;

/** Варианты правила «На проверке»; первый этап называем по имени — им и меряется. */
export function reviewOptions(stages: readonly DeployStage[]): Array<{ value: DeployReviewOn; label: string }> {
  const name = stages[0]?.name.trim() || tr('первый этап');
  const more = stages.length > 1;
  return [
    { value: 'merged', label: more ? tr('MR влит в ветку этапа «{v0}» или следующего', { v0: name }) : tr('MR влит в ветку этапа «{v0}»', { v0: name }) },
    { value: 'deployed', label: more ? tr('код выложен на этап «{v0}» или следующий', { v0: name }) : tr('код выложен на этап «{v0}»', { v0: name }) },
    { value: 'opened', label: tr('MR открыт или влит в любую ветку — как без схемы') },
  ];
}

const newStage = (kind: DeployStageKind, branch: string, environment: string): DeployStage => ({
  id: null, name: tr(STAGE_KIND_OPTIONS.find((o) => o.value === kind)!.label), kind, targets: [{ repoId: null, branch, environment }],
});

/** Новый этап встаёт перед продом: прод — конец пути. */
export function addStage(stages: readonly DeployStage[]): DeployStage[] {
  const hasProd = stages.at(-1)?.kind === 'prod';
  const added = newStage(stages.some((s) => s.kind === 'test') ? 'preprod' : 'test', '', '');
  return hasProd ? [...stages.slice(0, -1), added, stages.at(-1)!] : [...stages, added];
}

/** Заготовка: известное из GitLab подставлено, остальное человек допишет. */
export function templateScheme(kind: 'test-prod' | 'prod', data: Pick<DeploySchemeSettings, 'repos' | 'seen'>): DeployScheme {
  const main = data.repos.find((r) => r.defaultBranch)?.defaultBranch ?? 'main';
  const prod = newStage('prod', main, data.seen.find((s) => /^prod/i.test(s.environment))?.environment ?? 'production');
  if (kind === 'prod') return { enabled: true, reviewOn: 'merged', stages: [prod] };
  const test = data.seen.find((s) => s.branch !== main && s.environment !== prod.targets[0]!.environment);
  return { enabled: true, reviewOn: 'merged', stages: [newStage('test', test?.branch ?? 'test', test?.environment ?? 'test'), prod] };
}

export const cloneScheme = (s: DeployScheme): DeployScheme => ({
  ...s, stages: s.stages.map((x) => ({ ...x, targets: x.targets.map((t) => ({ ...t })) })),
});

/** Ветка и окружение этапа для репозиториев проекта: чужих репозиториев продукта не показываем. */
export function ownTargets(stage: DeployStage, repos: DeploySchemeSettings['repos']): DeployTarget[] {
  return stage.targets.filter((t) => t.repoId === null || repos.some((r) => r.id === t.repoId));
}

/** Своя схема по образцу схемы продукта: этапы новые, строки чужих репозиториев не переносятся. */
export const copyScheme = (s: DeployScheme, repos: DeploySchemeSettings['repos']): DeployScheme => ({
  ...s, enabled: true,
  stages: s.stages.map((x) => ({ ...x, id: null, targets: ownTargets(x, repos).map((t) => ({ ...t })) })),
});

/** Почему схема продукта здесь не действует; null — действует или продукта нет. */
export function mismatchText(data: Pick<DeploySchemeSettings, 'parentProduct' | 'mismatch' | 'repos'>): string | null {
  const { parentProduct: product, mismatch } = data;
  if (!product || !mismatch) return null;
  if (mismatch.reason === 'off') return tr('У продукта «{v0}» нет включённой схемы выкладки.', { v0: product.title });
  if (mismatch.reason === 'no_repos') return tr('Схему продукта «{v0}» не взять: у проекта не отмечены репозитории.', { v0: product.title });
  const names = mismatch.repoIds.map((id) => data.repos.find((r) => r.id === id)?.name ?? `№ ${id}`);
  return tr('Схему продукта «{v0}» не взять: в ней описаны не все репозитории проекта. Не хватает: {v1}.', { v0: product.title, v1: names.join(', ') });
}

const NAMES_SHOWN = 5;
export function projectNames(projects: readonly ProductRef[]): string {
  const names = projects.slice(0, NAMES_SHOWN).map((p) => `«${p.title}»`).join(', ');
  return projects.length > NAMES_SHOWN ? tr('{v0} и ещё {v1}', { v0: names, v1: projects.length - NAMES_SHOWN }) : names;
}

/** Список считается по доступным человеку проектам — полным его не называем. */
export const ONLY_VISIBLE = i18n('Показаны доступные вам проекты.');
const NEXT_EVENT = i18n('Статусы изменятся не сразу, а со следующих событий GitLab.');

/** Предупреждение до сохранения отметки «Сам продукт» или «Входит в»; null — предупреждать не о чем. */
export function impactText(impact: DeploySchemeImpact, change: 'mark' | 'unmark' | 'move'): string | null {
  if (!impact.projects.length) return null;
  const names = projectNames(impact.projects);
  const visible = tr(ONLY_VISIBLE);
  const nextEvent = tr(NEXT_EVENT);
  const takes = (p: ProductRef): string =>
    tr('Схему выкладки продукта «{v0}» возьмут проекты без своей схемы, если в ней описаны все их репозитории: {v1}.', { v0: p.title, v1: names });
  if (change === 'unmark') return impact.product && tr('Проекты, которые берут схему выкладки отсюда, вернутся к общим правилам: {v0}. {v1} {v2}', { v0: names, v1: visible, v2: nextEvent });
  if (impact.product) return `${takes(impact.product)} ${visible} ${nextEvent}`;
  if (impact.leaving) return tr('Схему выкладки продукта «{v0}» перестанут брать проекты без своей: {v1}. {v2} {v3}', { v0: impact.leaving.title, v1: names, v2: visible, v3: nextEvent });
  return null;
}

export const sameScheme = (a: DeployScheme, b: DeployScheme): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Почему схему нельзя сохранить; null — можно. */
export function schemeProblem(s: DeployScheme): string | null {
  if (s.enabled && !s.stages.length) return tr('Добавьте хотя бы один этап');
  const places = new Set<string>();
  for (const [i, stage] of s.stages.entries()) {
    const name = stage.name.trim();
    if (!name) return tr('Назовите этап {v0}', { v0: i + 1 });
    if (stage.kind === 'prod' && i < s.stages.length - 1) return tr('Прод — последний этап, и он один');
    const repos = new Set<number | null>();
    for (const t of stage.targets) {
      if (!t.branch.trim() || !t.environment.trim()) return tr('Этап «{v0}»: укажите ветку и окружение', { v0: name });
      if (repos.has(t.repoId)) return tr('Этап «{v0}»: репозиторий указан дважды', { v0: name });
      repos.add(t.repoId);
      const place = `${t.repoId ?? ''}|${t.environment.trim().toLowerCase()}`;
      if (places.has(place)) return tr('Окружение {v0} указано у двух этапов', { v0: t.environment.trim() });
      places.add(place);
    }
  }
  return null;
}

/**
 * Окружения схемы, о которых GitLab ещё не сообщал: опечатка в имени или в
 * .gitlab-ci.yml репозитория нет `environment` — такой этап никогда не наступит.
 */
export function unseenEnvironments(s: DeployScheme, seen: DeploySchemeSettings['seen']): string[] {
  const known = (repoId: number | null, env: string): boolean =>
    seen.some((x) => (repoId === null || x.repoId === repoId) && x.environment.toLowerCase() === env.toLowerCase());
  return [...new Set(s.stages.flatMap((x) => x.targets)
    .filter((t) => t.environment.trim() && !known(t.repoId, t.environment.trim())).map((t) => t.environment.trim()))];
}
