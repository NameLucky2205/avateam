// Состав и подписи экрана «Моя работа» (GitLab #388).
import { projectRoleLabel, sortProjectRoles, type ProjectRole } from '@avateam/shared';
import type { MyWork, WorkDetails, WorkReleaseCard, WorkSprint, WorkTask } from '../api/dev-my-work';
import type { TaskListScope } from '../api/boards';
import { compactDayWithYear, localDateInput } from './dev-dates';
import { plural } from './intake-rows';

/*
 * Состав экрана — порядок блоков по умолчанию и его подстройка под роли
 * сотрудника в проектах (GitLab #388, target-architecture.md §9). Ни одна роль
 * не скрывает блоки с данными — меняется только приоритет показа.
 */
export const MAIN_BLOCKS = ['decisions', 'reviews', 'sprint', 'rest', 'waiting', 'released'] as const;
export const SIDE_BLOCKS = ['sprints', 'releases', 'milestones', 'meetings'] as const;
/** Чужие задачи не должны отодвигать свои: сначала столько строк, остальные — по кнопке. */
export const WAITING_SHORT = 5;
export type MainBlock = (typeof MAIN_BLOCKS)[number];
export type SideBlock = (typeof SIDE_BLOCKS)[number];

/** В блоке «Релизы продуктов» — только открытые релизы (GitLab #425). */
export const productReleasesOf = (work: MyWork | null): WorkReleaseCard[] =>
  (work?.releases ?? []).filter((r) => r.kind === 'release');

/** Вехи со сроком отдельно от релизов (со старым сервером — из общего списка). */
export const dueMilestonesOf = (work: MyWork | null): WorkReleaseCard[] =>
  work?.milestones ?? (work?.releases ?? []).filter((r) => r.kind !== 'release');

export interface RoleWorkLayout {
  main: readonly MainBlock[];
  side: readonly SideBlock[];
  focusRole: ProjectRole | null;
}

const ROLE_LAYOUTS: Record<ProjectRole, { main: readonly MainBlock[]; side: readonly SideBlock[] }> = {
  developer: { main: MAIN_BLOCKS, side: SIDE_BLOCKS },
  designer: { main: MAIN_BLOCKS, side: SIDE_BLOCKS },
  team_lead: {
    main: ['decisions', 'reviews', 'waiting', 'sprint', 'rest', 'released'],
    side: ['sprints', 'releases', 'milestones', 'meetings'],
  },
  qa: {
    main: ['decisions', 'released', 'sprint', 'reviews', 'rest', 'waiting'],
    side: ['releases', 'milestones', 'sprints', 'meetings'],
  },
  devops: {
    main: ['decisions', 'released', 'reviews', 'sprint', 'rest', 'waiting'],
    side: ['releases', 'milestones', 'sprints', 'meetings'],
  },
  product_manager: {
    main: ['decisions', 'waiting', 'released', 'sprint', 'rest', 'reviews'],
    side: ['releases', 'milestones', 'sprints', 'meetings'],
  },
  cto: {
    main: ['decisions', 'waiting', 'released', 'sprint', 'rest', 'reviews'],
    side: ['releases', 'milestones', 'sprints', 'meetings'],
  },
};

/** Приоритет выбора раскладки, если у человека несколько ролей в разных проектах. */
const ROLE_FOCUS_PRIORITY: readonly ProjectRole[] = [
  'cto', 'product_manager', 'team_lead', 'qa', 'devops', 'developer', 'designer',
];

/** Порядок блоков «Моей работы» с учётом ролей сотрудника в проектах (GitLab #388). */
export function blocksForRoles(roles: readonly ProjectRole[] | null | undefined): RoleWorkLayout {
  const list = roles?.length ? sortProjectRoles(roles) : [];
  const focusRole = ROLE_FOCUS_PRIORITY.find((r) => list.includes(r)) ?? null;
  if (!focusRole) return { main: MAIN_BLOCKS, side: SIDE_BLOCKS, focusRole: null };
  const picked = ROLE_LAYOUTS[focusRole];
  return { main: picked.main, side: picked.side, focusRole };
}

/** Подпись ролей для шапки экрана: «Тимлид · Разработчик»; null — ролей нет. */
export function roleSummaryLabel(roles: readonly ProjectRole[] | null | undefined): string | null {
  const list = roles?.length ? sortProjectRoles(roles) : [];
  return list.length ? list.map((r) => projectRoleLabel(r)).join(' · ') : null;
}

/** Только безопасные http(s)-ссылки для перехода в Git-репозиторий. */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export const SCOPES: ReadonlyArray<{ key: Exclude<TaskListScope, 'user'>; label: string }> = [
  { key: 'mine', label: 'На мне' },
  { key: 'created', label: 'Я постановщик' },
  { key: 'watching', label: 'Наблюдаю' },
  { key: 'all', label: 'Все задачи' },
];

/** Сколько на отборе; у «Все задачи» числа нет — считать всю ERP ради подписи незачем. */
export function scopeCount(work: MyWork | null, key: TaskListScope): number | null {
  return work && (key === 'mine' || key === 'created' || key === 'watching') ? work.counts[key] : null;
}

/** Задачи, которые блоки уже показали: в списке ниже они не повторяются. */
export function shownTaskIds(work: MyWork | null): number[] {
  return work ? [...new Set([...work.sprint.items, ...work.released.items].map((t) => t.id))] : [];
}

/** Есть ли хоть одна оценка: без них колонка оценок не занимает места. */
export const hasEstimates = (tasks: readonly Pick<WorkTask, 'estimate'>[]): boolean => tasks.some((t) => t.estimate != null);

/**
 * Чего ждут от постановщика в «Я жду от других». Работа на проде, а задача
 * открыта — дело за ним; без исполнителя — тоже. Иначе ждать остаётся других.
 */
export function waitingAction(t: Pick<WorkTask, 'onProdSince' | 'assignees'>): { action: string; need?: string } {
  if (t.onProdSince) return { action: 'Проверить', need: 'на проде — проверьте и закройте' };
  if (!t.assignees.length) return { action: 'Назначить', need: 'назначьте исполнителя' };
  return { action: 'Открыть' };
}

/**
 * Подпись действия для моей задачи спринта (GitLab #402): если код уже дошёл
 * до прода, а задача ещё открыта, сразу видно, что осталось проверить и закрыть.
 */
export function sprintAction(t: Pick<WorkTask, 'onProdSince' | 'statusActive'>): { action: string; need?: string } {
  if (t.onProdSince && t.statusActive !== false) {
    return { action: 'Проверить', need: 'на проде — проверьте и закройте' };
  }
  return { action: 'Открыть' };
}

const STATUS_STEP: ReadonlyMap<string, number> = new Map([['new', 0], ['in_progress', 1], ['review', 2], ['done', 3], ['cancelled', 3]]);
const STAGE_STEP: ReadonlyMap<string, number> = new Map([
  ['backlog', 0], ['active', 1], ['waiting', 1], ['review', 2], ['done', 3], ['cancelled', 3],
]);

/**
 * Колонка для строки задачи. Этап колонки и статус расходятся — рядом с шагом
 * пути имя колонки читалось бы как ошибка («Бэклог» и «в работе»), поэтому оно
 * уходит в подсказку шага. Там только факт: почему разошлось, экран не знает.
 * Этап не задан или статус свой — сравнивать не с чем, колонка остаётся.
 */
export function columnPlace(
  t: Pick<WorkTask, 'columnName' | 'columnStage' | 'statusKey' | 'statusName' | 'statusActive'>,
): { column: string | null; hint?: string } {
  const stage = STAGE_STEP.get(t.columnStage ?? '');
  const status = t.statusActive === false ? 3 : STATUS_STEP.get(t.statusKey ?? '');
  if (stage == null || status == null || stage === status) return { column: t.columnName };
  return { column: null, hint: `Карточка стоит в колонке «${t.columnName}», статус задачи — «${t.statusName ?? t.statusKey}»` };
}

const DAY_MS = 86_400_000;
/** Календарных дней от даты до сегодня; отрицательное — дата впереди. */
export function daysSince(value: string, now = new Date()): number {
  const day = (v: string): number => Date.parse(`${v}T00:00:00Z`);
  return Math.round((day(localDateInput(now.toISOString())) - day(localDateInput(value))) / DAY_MS);
}
export const daysWord = (n: number): string => `${n} ${plural(n, 'день', 'дня', 'дней')}`;

/** «в работе 2 дня», «на проде с 12.12.26», «на проверке с сегодня». */
export function stepLabel(task: Pick<WorkDetails, 'path' | 'since' | 'onProdSince'>, now = new Date()): string {
  const step = (task.path.steps[task.path.current] ?? '').toLocaleLowerCase('ru');
  if (!task.since) return step;
  if (task.onProdSince) return `${step} с ${compactDayWithYear(task.since)}`;
  const days = daysSince(task.since, now);
  return days > 0 ? `${step} ${daysWord(days)}` : `${step} с сегодня`;
}

/** Очки, а где задачи не оценивают — сами задачи: ноль из нуля ни о чём не говорит. */
export function sprintProgress(s: Pick<WorkSprint, 'points' | 'donePoints' | 'tasks' | 'doneTasks'>): {
  done: number; total: number; percent: number; unit: string;
} {
  const [done, total] = s.points > 0 ? [s.donePoints, s.points] : [s.doneTasks, s.tasks];
  return {
    done, total, percent: total ? Math.round((100 * done) / total) : 0,
    unit: s.points > 0 ? plural(Math.round(total), 'очка', 'очков', 'очков') : plural(total, 'задачи', 'задач', 'задач'),
  };
}

/** «осталось 5 дней», «последний день», «закончился 2 дня назад». */
export function deadlineLabel(value: string | null, now = new Date()): { text: string; late: boolean } {
  if (!value) return { text: 'без даты окончания', late: false };
  const days = -daysSince(value, now);
  if (days < 0) return { text: `просрочен на ${daysWord(-days)}`, late: true };
  return { text: days === 0 ? 'сегодня' : `${plural(days, 'остался', 'осталось', 'осталось')} ${daysWord(days)}`, late: false };
}

/** «Сегодня», «Завтра», иначе «пн, 14.12.26». */
export function meetingDay(value: string, now = new Date()): string {
  const ahead = -daysSince(value, now);
  if (ahead <= 0) return 'Сегодня';
  if (ahead === 1) return 'Завтра';
  return `${new Date(value).toLocaleDateString('ru-RU', { weekday: 'short' })}, ${compactDayWithYear(value)}`;
}
