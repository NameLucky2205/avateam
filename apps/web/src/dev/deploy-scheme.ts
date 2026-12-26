// Схема выкладки проекта (GitLab #383): подписи, заготовки и проверка формы.
// Те же правила проверяет сервер (apps/api/src/dev/deploy-scheme-rules.ts).
import type {
  DeployReviewOn, DeployScheme, DeploySchemeImpact, DeploySchemeSettings, DeployStage, DeployStageKind, DeployTarget, ProductRef,
} from '../api/boards';

export const STAGE_KIND_OPTIONS: ReadonlyArray<{ value: DeployStageKind; label: string }> = [
  { value: 'test', label: 'Тест' },
  { value: 'preprod', label: 'Предпрод' },
  { value: 'prod', label: 'Прод' },
];

export const MAX_STAGES = 6;

/** Варианты правила «На проверке»; первый этап называем по имени — им и меряется. */
export function reviewOptions(stages: readonly DeployStage[]): Array<{ value: DeployReviewOn; label: string }> {
  const name = stages[0]?.name.trim() || 'первый этап';
  const more = stages.length > 1;
  return [
    { value: 'merged', label: `MR влит в ветку этапа «${name}»${more ? ' или следующего' : ''}` },
    { value: 'deployed', label: `код выложен на этап «${name}»${more ? ' или следующий' : ''}` },
    { value: 'opened', label: 'MR открыт или влит в любую ветку — как без схемы' },
  ];
}

const newStage = (kind: DeployStageKind, branch: string, environment: string): DeployStage => ({
  id: null, name: STAGE_KIND_OPTIONS.find((o) => o.value === kind)!.label, kind, targets: [{ repoId: null, branch, environment }],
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
  if (mismatch.reason === 'off') return `У продукта «${product.title}» нет включённой схемы выкладки.`;
  if (mismatch.reason === 'no_repos') return `Схему продукта «${product.title}» не взять: у проекта не отмечены репозитории.`;
  const names = mismatch.repoIds.map((id) => data.repos.find((r) => r.id === id)?.name ?? `№ ${id}`);
  return `Схему продукта «${product.title}» не взять: в ней описаны не все репозитории проекта. Не хватает: ${names.join(', ')}.`;
}

const NAMES_SHOWN = 5;
export function projectNames(projects: readonly ProductRef[]): string {
  const names = projects.slice(0, NAMES_SHOWN).map((p) => `«${p.title}»`).join(', ');
  return projects.length > NAMES_SHOWN ? `${names} и ещё ${projects.length - NAMES_SHOWN}` : names;
}

/** Список считается по доступным человеку проектам — полным его не называем. */
export const ONLY_VISIBLE = 'Показаны доступные вам проекты.';
const NEXT_EVENT = 'Статусы изменятся не сразу, а со следующих событий GitLab.';

/** Предупреждение до сохранения отметки «Сам продукт» или «Входит в»; null — предупреждать не о чем. */
export function impactText(impact: DeploySchemeImpact, change: 'mark' | 'unmark' | 'move'): string | null {
  if (!impact.projects.length) return null;
  const names = projectNames(impact.projects);
  const takes = (p: ProductRef): string =>
    `Схему выкладки продукта «${p.title}» возьмут проекты без своей схемы, если в ней описаны все их репозитории: ${names}.`;
  if (change === 'unmark') return impact.product && `Проекты, которые берут схему выкладки отсюда, вернутся к общим правилам: ${names}. ${ONLY_VISIBLE} ${NEXT_EVENT}`;
  if (impact.product) return `${takes(impact.product)} ${ONLY_VISIBLE} ${NEXT_EVENT}`;
  if (impact.leaving) return `Схему выкладки продукта «${impact.leaving.title}» перестанут брать проекты без своей: ${names}. ${ONLY_VISIBLE} ${NEXT_EVENT}`;
  return null;
}

export const sameScheme = (a: DeployScheme, b: DeployScheme): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Почему схему нельзя сохранить; null — можно. */
export function schemeProblem(s: DeployScheme): string | null {
  if (s.enabled && !s.stages.length) return 'Добавьте хотя бы один этап';
  const places = new Set<string>();
  for (const [i, stage] of s.stages.entries()) {
    const name = stage.name.trim();
    if (!name) return `Назовите этап ${i + 1}`;
    if (stage.kind === 'prod' && i < s.stages.length - 1) return 'Прод — последний этап, и он один';
    const repos = new Set<number | null>();
    for (const t of stage.targets) {
      if (!t.branch.trim() || !t.environment.trim()) return `Этап «${name}»: укажите ветку и окружение`;
      if (repos.has(t.repoId)) return `Этап «${name}»: репозиторий указан дважды`;
      repos.add(t.repoId);
      const place = `${t.repoId ?? ''}|${t.environment.trim().toLowerCase()}`;
      if (places.has(place)) return `Окружение ${t.environment.trim()} указано у двух этапов`;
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
