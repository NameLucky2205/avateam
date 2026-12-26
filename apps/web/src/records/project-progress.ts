import { t } from '@/i18n';
// «Прогресс» проекта — только по его задачам (решение владельца 21.10.2026).
//
// Было (GitLab #29, жучок №154): поле метамодели «Прогресс, %» никто не
// заполнял, в карточке у всех проектов стоял прочерк; затем (ae738f5d) рядом с
// ручным значением появился расчёт, а ручное считалось главнее — две правды о
// прогрессе. Стало: ручное поле выведено из употребления (options.retired,
// миграция 0212) и нигде не показывается, а «Прогресс» в сводке карточки —
// доля закрытых задач, которую сервер считает на лету
// (GET /api/projects/:id/progress).

export interface ProjectProgress {
  total: number;
  closed: number;
  /** null — задач нет, делить не на что. */
  percent: number | null;
}

/** Ключ бывшего ручного поля «Прогресс, %» у типа «Проект». */
export const PROGRESS_FIELD_KEY = 'progress';

/** Бывшее ручное поле прогресса проекта: в карточке его место занимает расчёт. */
export function isProjectProgressField(typeKey: string | null | undefined, fieldKey: string): boolean {
  return typeKey === 'project' && fieldKey === PROGRESS_FIELD_KEY;
}

/** Расчёт по задачам словами: «30 % · закрыто 3 из 10 задач». */
export function autoProgressText(auto: ProjectProgress | null): string | null {
  if (!auto) return null;
  if (auto.total === 0 || auto.percent == null) return t('задач нет');
  return t('{v0} % · закрыто {v1} из {v2} задач', { v0: auto.percent, v1: auto.closed, v2: auto.total });
}

/** Что показать в сводке карточки: расчёт по задачам; не посчитали — прочерк, а не 0 %. */
export function projectProgressLabel(auto: ProjectProgress | null): string {
  return autoProgressText(auto) ?? '—';
}
