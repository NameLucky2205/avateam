// Какие статусы типа предлагать человеку.
//
// Было (жучок №116, п. 4): в выборе статуса задачи стояли «Устаревший процесс»,
// «Самозанятые (НПД)», «Актуальная статья» — названия процессов Planfix, а не
// шаги работы над задачей. Перенос 0059 завёл их статусами задачи, чтобы
// записи не остались без статуса, и с тех пор их предлагали каждой новой
// задаче. Удалить нельзя: у перенесённых записей это настоящий статус.
//
// Стало: статус бывает архивным (statuses.archived, 0187; переключатель в
// конструкторе статусов). Архивный не предлагается в выборе и массовой смене,
// а в фильтре и на канбане виден, только пока у записей он есть. Текущий
// статус записи в её выборе остаётся всегда — иначе поле опустело бы.
//
// Чистые функции без Vue — проверяются тестами (status-pick.test.ts).

export interface PickStatus {
  key: string;
  archived?: boolean;
}

/** Статусы для выбора и массовой смены: без архивных, кроме текущего. */
export function pickableStatuses<T extends PickStatus>(statuses: readonly T[], currentKey?: string | null): T[] {
  return statuses.filter((s) => s.archived !== true || s.key === currentKey);
}

/** Статусы для фильтра и колонок: архивный — только если у записей он есть. */
export function listedStatuses<T extends PickStatus>(statuses: readonly T[], usedKeys: ReadonlySet<string>): T[] {
  return statuses.filter((s) => s.archived !== true || usedKeys.has(s.key));
}
