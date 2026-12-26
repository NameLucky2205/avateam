/*
 * Открытые подзадачи при закрытии родителя — чистые правила без базы
 * (жучки №124, №128, №226; проверка — records-open-children.ts, тесты —
 * __tests__/open-children-rules.test.ts).
 */

export const OPEN_CHILDREN_CODE = 'open_children';

export interface OpenChild {
  id: number;
  title: string | null;
  typeKey: string;
  statusSetId: number;
  /** Видна ли подзадача тому, кто закрывает: невидимые не называем по имени. */
  visible: boolean;
}

/** Слово по числу: 1 подзадача, 2 подзадачи, 5 подзадач. */
function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

/** Текст отказа: сколько подзадач открыто и какие (первые три видимые по названию). */
export function openChildrenMessage(children: readonly Pick<OpenChild, 'id' | 'title' | 'visible'>[]): string {
  const named = children.filter((c) => c.visible).slice(0, 3).map((c) => `«${c.title?.trim() || `#${c.id}`}»`);
  const rest = children.length - named.length;
  const list = named.length
    ? ` (${named.join(', ')}${rest > 0 ? ` и ещё ${rest}` : ''})`
    : '';
  const what = plural(children.length, 'подзадача не завершена', 'подзадачи не завершены', 'подзадач не завершены');
  return `У задачи ${children.length} ${what}${list}. Закройте их вместе с задачей или отмените закрытие.`;
}

/** Завершающий статус для подзадачи другого типа: «Выполнена», если есть, иначе первый завершающий. */
export function finalStatusKey(statuses: ReadonlyArray<{ key: string; active: boolean }>): string | null {
  const inactive = statuses.filter((s) => !s.active);
  return (inactive.find((s) => s.key === 'done') ?? inactive[0])?.key ?? null;
}

/**
 * Закрывает ли переход запись: из рабочего статуса в завершающий. Смена между
 * завершающими («Выполнена» → «Отменена») и неизвестный статус — не закрытие:
 * второе отклонит сама смена статуса.
 */
export function closesRecord(currentActive: boolean | null, targetActive: boolean | null): boolean {
  return targetActive === false && currentActive !== false;
}
