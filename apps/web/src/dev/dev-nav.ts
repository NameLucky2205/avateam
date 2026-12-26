/**
 * Два уровня навигации «Разработки» (GitLab #387, docs/modules/dev/target-architecture.md §4).
 *
 * Было: одна полоса, где рядом стояли личное («Мои задачи»), проектное
 * («Разбор», «Доска») и общее («Проекты») — чей это разбор и чья доска, из неё
 * не следовало. Стало: сверху то, что над проектами, под ней — экраны одного
 * проекта, и проект назван.
 *
 * Пункт есть только там, где за ним уже есть работающий экран (включая «Замыслы», GitLab #399).
 *
 * Чистые функции без Vue — проверяются тестами (dev-nav.test.ts).
 */
import type { NavCounts } from '../api';
import type { DevScreen } from './board-start';
import { i18n, t } from '@/i18n';

/** Ключ проекта в адресе. */
export const DEV_PROJECT_KEY = 'project';

export type NavLevel = 'top' | 'project';
export interface NavItem {
  key: DevScreen;
  label: string;
  hint?: string;
  /** Сколько там ждёт; нет поля — число ещё не пришло или его у экрана нет. */
  count?: number;
}

const TOP_ITEMS: readonly NavItem[] = [
  { key: 'mine', label: i18n('Моя работа') },
  { key: 'projects', label: i18n('Проекты') },
  { key: 'roadmap', label: i18n('Релизы'), hint: i18n('Сроки и вехи всех проектов, квартальные цели') },
  { key: 'qa', label: i18n('Проверка'), hint: i18n('Очередь QA по всем проектам и готовность релизов') },
  { key: 'people', label: i18n('Люди и загрузка') },
  { key: 'reports', label: i18n('Отчёты'), hint: i18n('Отчёты по всем проектам') },
];

export function topNav(): readonly NavItem[] {
  return TOP_ITEMS.map((item) => ({
    ...item,
    label: t(item.label),
    ...(item.hint ? { hint: t(item.hint) } : {}),
  }));
}

/**
 * Уровень экрана. «Релизы» и «Отчёты» есть на обоих: с проектом в адресе это
 * экран проекта, без него — общий. Поэтому старые ссылки `screen=roadmap` и
 * `screen=reports` открывают то же, что открывали.
 */
export function navLevel(screen: DevScreen, projectId: number | null): NavLevel {
  if (screen === 'mine' || screen === 'projects' || screen === 'people') return 'top';
  if (screen === 'roadmap' || screen === 'reports' || screen === 'qa') return projectId == null ? 'top' : 'project';
  return 'project';
}

/** Пункт верхней полосы: внутри проекта подсвечены «Проекты». */
export function activeTopItem(screen: DevScreen, projectId: number | null): DevScreen {
  return navLevel(screen, projectId) === 'top' ? screen : 'projects';
}

/** Как команда называет свою доску: есть спринты — «Спринт», нет — «Поток». */
export function boardItemLabel(hasSprints: boolean): string {
  return hasSprints ? t('Спринт') : t('Поток');
}

/**
 * Имя идущего спринта вместо общего слова: «Спринт 24». Длинное или названное
 * по-своему имя полосу не растягивает — оно остаётся в подсказке.
 */
function boardItem(hasSprints: boolean, sprint: string | null | undefined): NavItem {
  if (!sprint) return { key: 'board', label: boardItemLabel(hasSprints), hint: t('Доски проекта') };
  return { key: 'board', label: /^Спринт \S{1,6}$/.test(sprint) ? sprint : boardItemLabel(true), hint: t('Доски проекта. Идёт «{v0}»', { v0: sprint }) };
}

/**
 * Экраны проекта. Без проекта остаются экраны, которые умеют показать все
 * проекты сразу, — разбор и вики, — и доски, не привязанные ни к одному.
 */
export function projectNav(input: { projectId: number | null; hasSprints: boolean; looseBoards: boolean; counts?: NavCounts | null }): NavItem[] {
  const counts = input.counts;
  const board = boardItem(input.hasSprints, input.projectId == null ? null : counts?.sprint);
  if (input.projectId == null) {
    return [
      { key: 'intake', label: t('Разбор') },
      { key: 'qa', label: t('Проверка') },
      ...(input.looseBoards ? [{ ...board, hint: t('Доски без проекта') }] : []),
      { key: 'wiki', label: t('Вики') },
    ];
  }
  return [
    { key: 'overview', label: t('Обзор') },
    { key: 'ideas', label: t('Замыслы'), hint: t('Обсуждение продуктовых идей до решения «делаем» и создания эпика') },
    { key: 'intake', label: t('Разбор'), count: counts?.intake },
    { key: 'backlog', label: t('Бэклог'), count: counts?.backlog, hint: t('Очередь принятых задач: вехи, оценки, что взять в спринт') },
    board,
    { key: 'qa', label: t('Проверка'), hint: t('Очередь QA и готовность релизов к выпуску') },
    { key: 'roadmap', label: t('Релизы'), count: counts?.releases || undefined, hint: t('Сроки и вехи проекта') },
    { key: 'code', label: t('Код и выкладка'), hint: t('Репозитории, коммиты, запросы на вливание и схема выкладки проекта') },
    { key: 'wiki', label: t('Вики') },
    { key: 'reports', label: t('Отчёты'), hint: t('Отчёты по этому проекту') },
    { key: 'settings', label: t('Настройки'), hint: t('Все правила проекта: команда и роли, доски, автоматизация, код и архив') },
  ];
}

/** Экраны, которые работают по всем проектам сразу (без выбранного проекта). */
function supportsAllProjects(screen: DevScreen): boolean {
  return screen === 'wiki' || screen === 'intake' || screen === 'qa' || screen === 'roadmap' || screen === 'reports';
}

/**
 * Экран после смены проекта: тот же, если он там есть. С общего экрана человек
 * попадает в «Обзор» проекта, а из проекта во «Все проекты» — остаётся на
 * экране, если тот умеет общий вид (вики, разбор, релизы, отчёты), иначе в «Разбор».
 */
export function screenAfterSwitch(screen: DevScreen, from: number | null, to: number | null): DevScreen {
  if (to == null) return supportsAllProjects(screen) ? screen : 'intake';
  return navLevel(screen, from) === 'top' ? 'overview' : screen;
}

/** Экраны, которых без проекта не бывает. */
function needsProject(screen: DevScreen): boolean {
  return screen === 'overview' || screen === 'ideas' || screen === 'backlog' || screen === 'code' || screen === 'settings';
}

/**
 * Проект для ссылки, которая его не назвала. Экраны одного проекта (needsProject)
 * без него не бывают — подставляем последний. Остальные экраны без проекта
 * работают сами: разбор и вики показывают все проекты, и старые ссылки на них
 * обязаны открывать прежнее.
 */
export function projectForLink(screen: DevScreen, projectId: number | null, last: number | null): number | null {
  return projectId ?? (needsProject(screen) ? last : null);
}

/** Экран одного проекта без проекта в адресе показать нечего — открываем список проектов. */
export function screenWithProject(screen: DevScreen, projectId: number | null): DevScreen {
  return projectId == null && needsProject(screen) ? 'projects' : screen;
}

/** Проект для адреса: общим экранам он не нужен, а доска сама знает свой проект. */
export function projectHash(screen: DevScreen, projectId: number | null, hasBoard: boolean): string | null {
  if (projectId == null || navLevel(screen, projectId) === 'top' || (screen === 'board' && hasBoard)) return null;
  return String(projectId);
}

interface SprintBoard { id: number; kind: string; closedAt: string | null }

/** Доски, о которых ещё надо спросить сервер, ведут ли на них спринты. */
export function boardsToAskSprints(boards: readonly SprintBoard[], known: ReadonlyMap<number, boolean>): number[] {
  if (boards.some((b) => !b.closedAt && b.kind === 'sprint')) return [];
  return boards
    .filter((b) => !b.closedAt && (b.kind === 'standard' || b.kind === 'backlog') && !known.has(b.id))
    .map((b) => b.id);
}

/**
 * Работает ли команда спринтами: открыта доска-спринт или на постоянной доске
 * был хоть один спринт. Завершённые тоже считаются: между спринтами команда не
 * становится потоковой.
 */
export function teamHasSprints(boards: readonly SprintBoard[], known: ReadonlyMap<number, boolean>): boolean {
  return boards.some((b) => !b.closedAt && (b.kind === 'sprint' || known.get(b.id) === true));
}

/** Доска проекта при входе: последняя открытая, если она отсюда, иначе первая рабочая; вехи — когда другой нет. */
export function boardOfProject(boards: readonly SprintBoard[], lastId: number | null): number | null {
  const open = boards.filter((b) => !b.closedAt);
  const pick = open.find((b) => b.id === lastId) ?? open.find((b) => b.kind !== 'milestones') ?? open[0];
  return pick?.id ?? null;
}
