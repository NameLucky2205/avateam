import { intlLocale } from '@/i18n';
// Личная раскладка списка досок: избранные проекты, порядок проектов, порядок
// досок внутри проекта.
//
// Всё это — отображение, а не данные: одному удобно держать сверху проект, за
// который он отвечает, другому — свой. Порядок досок при этом хранился в общей
// колонке boards.position, и человек, передвинувший доску у себя, двигал её
// всем (найдено 13.09.2026). Избранное и порядок проектов жили в localStorage
// одного браузера и привязывались к ИМЕНИ проекта: на другом устройстве их не
// было вовсе, а переименование проекта теряло их молча.
//
// Поэтому: ключ — id записи проекта, хранилище — user_ui_prefs (строка на
// человека, см. ui-prefs.ts), а общий порядок остаётся умолчанием для тех, кто
// ничего не двигал.

/** Группа проекта в том виде, в каком её знает список слева. */
export interface ProjectLike {
  name: string;
  projectId: number | null;
}

/** Доска в том виде, в каком её знает список: id и общий порядок. */
export interface BoardLike {
  id: number;
  position: number;
}

/**
 * Опознаватель проекта в настройках: id записи, а для групп без карточки
 * («Без проекта») — имя с приставкой, чтобы ключи двух видов не столкнулись.
 */
export function projectKey(group: ProjectLike): string {
  return group.projectId != null ? `p${group.projectId}` : `n:${group.name}`;
}

/**
 * Разложить проекты по личному порядку. Ключи, которым больше не отвечает ни
 * один проект, пропускаются; проекты, заведённые после раскладки, встают в
 * конец, сохраняя исходную очерёдность между собой.
 */
export function projectsInPersonalOrder<T extends ProjectLike>(groups: readonly T[], order: readonly string[]): T[] {
  return sortByKeys(groups, order, projectKey);
}

/**
 * Разложить доски по личному порядку. Пустой порядок означает «человек ничего
 * не двигал» — тогда командует общий position.
 */
export function boardsInPersonalOrder<T extends BoardLike>(boards: readonly T[], order: readonly number[]): T[] {
  const byPosition = [...boards].sort((a, b) => a.position - b.position || a.id - b.id);
  return sortByKeys(byPosition, order.map(String), (b) => String(b.id));
}

/**
 * Переставить элемент перед другим и вернуть полный порядок.
 *
 * Порядок возвращается целиком, а не «сдвинь на одну»: так результат не
 * зависит от того, дошло ли предыдущее сохранение. Если сохранённого порядка
 * ещё нет, за основу берётся текущий видимый список (visible).
 */
export function moveInOrder<T extends string | number>(
  order: readonly T[],
  dragged: T,
  before: T,
  visible: readonly T[] = [],
): T[] {
  if (dragged === before) return [...order];
  const base = order.length > 0 ? [...order] : [...visible];
  for (const id of visible) if (!base.includes(id)) base.push(id);

  /*
   * Место назначения считаем по списку ДО изъятия — так перетаскивание ведёт
   * себя привычно: вверх элемент встаёт перед целью, вниз — на её место.
   * Индекс, посчитанный после изъятия, при движении вниз промахивался на один,
   * и доска возвращалась туда, откуда её тащили.
   */
  const fromIdx = base.indexOf(dragged);
  const toIdx = base.indexOf(before);
  if (fromIdx < 0) return toIdx < 0 ? [...base, dragged] : insertAt(base, dragged, toIdx);
  if (toIdx < 0) return [...base.filter((x) => x !== dragged), dragged];

  const next = [...base];
  next.splice(toIdx, 0, ...next.splice(fromIdx, 1));
  return next;
}

/**
 * Проекты, разложенные по личным папкам.
 *
 * Жучок №52: «Раздел Разработка, необходимо добавить группировку проектов» —
 * в списке слева их два десятка плоским столбцом, и глазами он не читается.
 *
 * Папка — личная и по имени: у разных людей группировка разная («мои», «на
 * поддержке», «чужие»), а общая раскладка означала бы, что один человек
 * перекладывает список всем — ровно та ошибка, которую уже исправляли с
 * порядком досок 13.09.2026.
 *
 * Проекты без папки идут последней группой с пустым именем: прятать их в
 * «Прочее» нельзя — для того, кто папками не пользуется, это весь список.
 */
export interface FolderedProjects<T> {
  /** Имя папки; пустая строка — проекты вне папок. */
  name: string;
  projects: T[];
}

export function projectsByFolder<T extends ProjectLike>(
  groups: readonly T[], folders: Readonly<Record<string, string>>
): Array<FolderedProjects<T>> {
  const byName = new Map<string, T[]>();
  for (const g of groups) {
    const name = folders[projectKey(g)] ?? '';
    byName.set(name, [...(byName.get(name) ?? []), g]);
  }
  return [...byName.entries()]
    .sort(([a], [b]) => {
      if (a === b) return 0;
      if (a === '') return 1;   // «без папки» — всегда внизу
      if (b === '') return -1;
      return a.localeCompare(b, intlLocale());
    })
    .map(([name, projects]) => ({ name, projects }));
}

/** Положить проект в папку; пустое имя — вынуть из папок вовсе. */
export function assignFolder(
  folders: Readonly<Record<string, string>>, key: string, folder: string
): Record<string, string> {
  const name = folder.trim();
  if (!name) {
    const { [key]: _removed, ...rest } = folders;
    return rest;
  }
  return { ...folders, [key]: name };
}

/** Имена существующих папок — для меню «переложить в…». */
export function folderNames(folders: Readonly<Record<string, string>>): string[] {
  return [...new Set(Object.values(folders))].filter(Boolean).sort((a, b) => a.localeCompare(b, intlLocale()));
}

/** Включить или выключить ключ в списке (избранное), не трогая исходный. */
export function toggleKey(keys: readonly string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key];
}

/**
 * Перевести сохранённые в браузере ИМЕНА проектов в ключи.
 *
 * Имя, которому больше не отвечает ни один проект, отбрасываем: закрепить
 * чужое избранное за живым проектом хуже, чем потерять строчку настройки.
 */
export function legacyNamesToKeys(names: readonly string[], groups: readonly ProjectLike[]): string[] {
  const byName = new Map(groups.map((g) => [g.name, projectKey(g)]));
  return names.map((n) => byName.get(n)).filter((k): k is string => k !== undefined);
}

/** Вставить элемент на заданное место нового списка. */
function insertAt<T>(list: readonly T[], item: T, at: number): T[] {
  const next = [...list];
  next.splice(at, 0, item);
  return next;
}

/** Разложить список по ключам: известные — в заданном порядке, остальные — следом. */
function sortByKeys<T>(items: readonly T[], order: readonly string[], keyOf: (item: T) => string): T[] {
  const rank = new Map(order.map((k, i) => [k, i]));
  return [...items].sort((a, b) => {
    const ra = rank.get(keyOf(a));
    const rb = rank.get(keyOf(b));
    if (ra === undefined && rb === undefined) return 0;
    if (ra === undefined) return 1;
    if (rb === undefined) return -1;
    return ra - rb;
  });
}
