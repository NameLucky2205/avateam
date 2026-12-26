// Подзадачи в карточке: срок по умолчанию и незавершённые при закрытии родителя.
// Чистые функции без Vue — их проверяют тесты (subtasks.test.ts).

const DAY_MS = 86_400_000;
/** Срок новой подзадачи, если у родителя его нет: неделя, конец рабочего дня. */
const DEFAULT_DAYS = 7;
const END_OF_WORKDAY_HOUR = 18;

/**
 * Срок новой подзадачи: неделя от сегодня, но не позже срока родителя.
 *
 * Подзадача молча получала «+7 дней» даже у родителя со сроком завтра — и
 * выходила позже самого родителя (жучки №124, №187). Срок у задачи обязателен,
 * поэтому совсем без срока подзадачу не создать; ближайший разумный — срок
 * родителя.
 */
export function defaultSubtaskDue(parentDueIso: string | null | undefined, now: Date = new Date()): Date {
  const week = new Date(now.getTime() + DEFAULT_DAYS * DAY_MS);
  week.setHours(END_OF_WORKDAY_HOUR, 0, 0, 0);
  if (!parentDueIso) return week;
  const parent = new Date(parentDueIso);
  if (Number.isNaN(parent.getTime())) return week;
  return parent.getTime() < week.getTime() ? parent : week;
}

export interface ChildStatus {
  id: number;
  title: string;
  /** false — подзадача в завершающем статусе; null — статуса нет (считаем открытой). */
  statusActive: boolean | null;
  objectTypeKey?: string;
}

/** Незавершённые подзадачи: их и спрашиваем при закрытии родителя (жучки №124, №128). */
export function openChildren<T extends ChildStatus>(children: readonly T[]): T[] {
  return children.filter((c) => c.statusActive !== false);
}

/** Текст вопроса: сколько подзадач открыто и какие (первые три по названию). */
export function openChildrenQuestion(children: readonly ChildStatus[]): string {
  const names = children.slice(0, 3).map((c) => `«${c.title || `#${c.id}`}»`).join(', ');
  const rest = children.length > 3 ? ` и ещё ${children.length - 3}` : '';
  return `Не завершено подзадач: ${children.length} (${names}${rest}). Завершить их вместе с этой задачей?`;
}

/** Слово по числу: 1 подзадача, 2 подзадачи, 5 подзадач. */
function pluralOf(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

/**
 * Пометка в блоке «Подзадачи» у закрытой задачи с открытыми подзадачами.
 *
 * Закрыть такого родителя молча больше нельзя (09ead15), но на боевом с
 * прежних времён осталось 12 закрытых задач с открытыми подзадачами
 * (#53754, #55903, #56962…). Закрывать подзадачи за людей массово не стали —
 * карточка честно говорит, что хвост висит и что с ним сделать (жучок №128).
 * parentActive: false — родитель в завершающем статусе; null — не знаем.
 */
export function closedParentNote(parentActive: boolean | null, children: readonly ChildStatus[]): string | null {
  if (parentActive !== false) return null;
  const n = openChildren(children).length;
  if (n === 0) return null;
  const what = pluralOf(n, 'подзадача не завершена', 'подзадачи не завершены', 'подзадач не завершены');
  const them = n === 1 ? 'её' : 'их';
  return `Задача закрыта, а ${n} ${what} — закройте ${them} или верните задачу в работу.`;
}
