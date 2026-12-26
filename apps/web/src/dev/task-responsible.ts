/*
 * Кто отвечает за задачу (GitLab #337): первый исполнитель.
 *
 * Было: пять исполнителей без главного — за результат не отвечал никто.
 * Стало: первый по порядку назначения помечен «отвечает»; остальные, включая
 * агентов, как были. Порядок даёт сервер (миграция 0303, assigned_seq) —
 * здесь только выбор из уже упорядоченного списка.
 * Почему наблюдатель и участник не отвечают: они в том же списке, но задачу
 * не делают. Роль может не прийти (подзадачи, старые ответы) — тогда строку
 * считаем исполнителем, иначе у таких задач отвечающего не было бы вовсе.
 */
export function responsibleIndex(assignees: ReadonlyArray<{ id: number; role?: string | null }>): number {
  return assignees.findIndex((a) => !a.role || a.role === 'assignee');
}

/** Тот же человек по id; null — исполнителей нет. */
export function responsibleId(assignees: ReadonlyArray<{ id: number; role?: string | null }>): number | null {
  return assignees[responsibleIndex(assignees)]?.id ?? null;
}
