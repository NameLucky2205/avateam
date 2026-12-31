import { t } from '@/i18n';
/**
 * Список «Проекты»: что сказать, когда он пуст, и что изменит «с завершёнными».
 *
 * Было (GitLab #140): у участника, которому не виден ни один проект, экран
 * говорил «Проектов с открытыми задачами нет. Включите „с завершёнными“» — он
 * включал, и не происходило ничего: завершённых тоже не было. «Нет проектов
 * вовсе» и «нет открытых» выглядели одинаково.
 *
 * Чистые функции без Vue — проверяются тестами (project-list.test.ts).
 */

/** Минимум строки проекта: сколько в нём открытых задач. */
export interface ProjectOpenCount {
  tasks: { open: number };
}

interface ProjectStatus { status?: string | null; statusKey?: string | null }

/** Проекты выбранного продукта; без ограничения — весь список (#665). */
export function projectsInScope<T extends { projectId: number }>(
  rows: readonly T[], projectIds?: ReadonlySet<number> | null,
): T[] {
  return projectIds ? rows.filter((r) => projectIds.has(r.projectId)) : [...rows];
}

/** При совпадении названий подсказываем, какой статус будет выбран. */
export function projectStatusOptions(rows: readonly ProjectStatus[]) {
  const labels = new Map(rows.map(r => [r.statusKey ?? null, r.status ?? t('Без статуса')]));
  const counts = new Map<string, number>();
  for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...labels].map(([key, name]) => ({
    key, label: key && counts.get(name)! > 1 ? name + ' · ' + key : name,
  }));
}

/** Выбранное состояние относится к проекту, независимо от количества его открытых задач. */
export function projectsForStatus<T extends ProjectOpenCount & ProjectStatus>(
  rows: readonly T[], status: string | null, withClosed: boolean,
): T[] {
  return rows.filter(r => status === '' ? withClosed || r.tasks.open > 0 : (r.statusKey ?? null) === status);
}

/** Сколько проектов прячет выключенный «с завершёнными» — те, где нет открытых задач. */
export function finishedProjectCount(rows: readonly ProjectOpenCount[]): number {
  return rows.filter((r) => r.tasks.open === 0).length;
}

/**
 * Текст пустого списка. null — список не пуст, текст не нужен.
 *
 * Различаем два случая: проектов не видно вообще (переключатель тут не
 * поможет — так и говорим) и есть только завершённые (подсказываем включить).
 */
export function projectsEmptyText(
  rows: readonly ProjectOpenCount[], withFinished: boolean, shown: number,
): string | null {
  if (shown > 0) return null;
  if (rows.length === 0) {
    return t('Вам не виден ни один проект: их нет или они скрыты настройками видимости. ')
      + t('Переключатель «с завершёнными» здесь ничего не добавит — попросите владельца проекта открыть к нему доступ.');
  }
  if (!withFinished) {
    const finished = finishedProjectCount(rows);
    if (finished > 0) {
      return t('Проектов с открытыми задачами нет. Завершённых — {v0}: включите «с завершёнными», чтобы их увидеть.', { v0: finished });
    }
  }
  return t('Проектов нет.');
}

/** Задачи проекта, нужные подписям ниже. */
export interface ProjectTaskCounts {
  overdue: number;
  unsorted: number;
  unassigned?: number;
  unassignedImported?: number;
}

/**
 * Подсказка к «не разобрано» (GitLab #168): что это и почему не в «Просрочено».
 * У «ВНУТРЕННИХ ДОКУМЕНТОВ» 709 «просроченных» оказались задачами Planfix с
 * давними сроками и без исполнителя в AVATEAM — руководитель видел пожар,
 * которого нет.
 */
export function unsortedTitle(tasks: ProjectTaskCounts): string {
  return t('Не разобрано: {v0} — перенесены из Planfix или Weeek с истёкшим сроком, ', { v0: tasks.unsorted })
    + t('исполнителя в Team ERP нет. В «Просрочено» не входят; в «Задачах → Просроченные» они есть — ')
    + t('назначьте исполнителя или закройте.');
}

/**
 * Пустой «Кто делает»: не «считать некого», а сколько задач без исполнителя и
 * откуда они.
 */
export function performersEmptyText(tasks: ProjectTaskCounts): string {
  const unassigned = tasks.unassigned ?? 0;
  if (unassigned === 0) return t('Исполнителей нет: открытых задач без исполнителя тоже нет — закрытые считаются, когда исполнитель — сотрудник.');
  const imported = tasks.unassignedImported ?? 0;
  const origin = imported === unassigned
    ? t('все перенесены из Planfix или Weeek')
    : imported > 0 ? t('{v0} из них перенесены из Planfix или Weeek', { v0: imported }) : t('заведены здесь');
  const why = imported > 0 ? t(' Исполнители старых систем сотрудниками Team ERP не стали — назначьте их заново.') : '';
  return t('Исполнители не назначены: {v0} открытых задач без исполнителя, {v1}.{v2}', { v0: unassigned, v1: origin, v2: why });
}
