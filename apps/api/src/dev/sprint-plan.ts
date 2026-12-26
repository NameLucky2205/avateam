import { t } from '@avateam/shared';
// Без чего спринт не запускают: даты, цель и ёмкость (GitLab #391).
//
// Правило одно на оба вида спринтов — внутри постоянной доски и доски-спринты
// прежнего образца. Идущие спринты, запущенные до правила, остаются рабочими:
// дозаполнять их можно по частям, а стереть уже заполненное нельзя.

export type SprintMissing = 'dates' | 'goal' | 'capacity';

export interface SprintPlan {
  startsOn: string | null;
  endsOn: string | null;
  goal: string | null;
  capacity: number | null;
}

/** Больше не бывает: потолок ловит опечатку, а не ограничивает команду. */
export const SPRINT_CAPACITY_MAX = 10_000;

const MISSING_TEXT: Record<SprintMissing, string> = {
  dates: 'даты начала и окончания',
  goal: 'цель',
  capacity: 'ёмкость в очках',
};

export function sprintMissing(plan: SprintPlan): SprintMissing[] {
  return [
    ...(plan.startsOn && plan.endsOn ? [] : ['dates' as const]),
    ...(plan.goal?.trim() ? [] : ['goal' as const]),
    ...(plan.capacity != null && plan.capacity > 0 ? [] : ['capacity' as const]),
  ];
}

const incomplete = (lead: string, missing: readonly SprintMissing[]): Error =>
  Object.assign(new Error(`${lead}: ${missing.map((m) => MISSING_TEXT[m]).join(', ')}`), {
    status: 400, code: 'sprint_incomplete',
  });

export function assertSprintReady(plan: SprintPlan): void {
  const missing = sprintMissing(plan);
  if (missing.length > 0) throw incomplete('Чтобы запустить спринт, заполните', missing);
}

/** Правка идущего спринта: незаполненное может остаться незаполненным, но не наоборот. */
export function assertSprintNotEmptied(before: SprintPlan, after: SprintPlan): void {
  const was = new Set(sprintMissing(before));
  const lost = sprintMissing(after).filter((m) => !was.has(m));
  if (lost.length > 0) throw incomplete('У идущего спринта нельзя стереть', lost);
}

export function normalizeCapacity(value: number | null | undefined): number | null {
  if (value == null) return null;
  if (!Number.isFinite(value) || value <= 0 || value > SPRINT_CAPACITY_MAX) {
    throw Object.assign(new Error(t('Ёмкость спринта — число очков от 0 до {v0}, больше нуля', { v0: SPRINT_CAPACITY_MAX })), { status: 400 });
  }
  return value;
}
