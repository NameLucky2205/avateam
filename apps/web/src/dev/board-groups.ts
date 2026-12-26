// Раскладка досок по проектам для списка слева.
//
// Проект — это запись, а не текст в имени доски. Раньше группой был префикс
// «Проект · Доска»: доска с правильным projectId, но без префикса, уезжала в
// общую кучу, а переименование проекта означало переписывание имён всех его
// досок. Здесь группа берётся из projectName, пришедшего с доской.
import type { Board } from '../api';
import { i18n, t } from '@/i18n';

/** Доски, не привязанные ни к одному проекту, собираются под этим именем. */
export const NO_PROJECT = i18n('Без проекта');

/** Локализованное отображаемое имя группы (для sentinel `NO_PROJECT`). */
export function groupDisplayName(name: string): string {
  return name === NO_PROJECT ? t(NO_PROJECT) : name;
}

export interface BoardGroup {
  name: string;
  /** Название записи без суффикса, различающего одноимённые проекты. */
  title: string;
  /** Запись проекта: ею создаются новые доски группы и правится название. */
  projectId: number | null;
  /** В какой проект входит этот; null — верхний уровень. */
  parentId?: number | null;
  /** Тип проекта: внутренний / внешний; null — не указан. */
  kind?: Board['projectKind'];
  /** Проект отмечен как сам продукт (GitLab #386). */
  isProduct?: boolean;
  /** Видимый человеку продукт, в который входит проект. */
  product?: { id: number; title: string } | null;
  /** Адрес логотипа проекта; null — логотипа нет (GitLab #372). */
  logoUrl?: string | null;
  boards: Array<Board & { short: string }>;
}

/**
 * Сгруппировать доски по проектам, сохраняя порядок их появления.
 *
 * Доски без проекта не прячем: иначе доска пропала бы из интерфейса совсем и
 * добраться до неё было бы нечем.
 */
export function groupBoardsByProject(boards: readonly Board[]): BoardGroup[] {
  const groups = new Map<string, BoardGroup>();
  for (const b of boards) {
    const name = b.projectName?.trim() || NO_PROJECT;
    const key = b.projectId == null ? 'none' : `project:${b.projectId}`;
    const cur = groups.get(key);
    const entry = { ...b, short: b.name };
    if (cur) {
      groups.set(key, {
        ...cur,
        boards: [...cur.boards, entry],
      });
    } else {
      const parent = b.projectParentId == null ? null : Number(b.projectParentId);
      groups.set(key, {
        name, title: name, projectId: b.projectId, parentId: Number.isSafeInteger(parent) ? parent : null, kind: b.projectKind ?? null,
        isProduct: b.projectIsProduct === true, product: b.projectProduct ?? null, logoUrl: b.projectLogoUrl ?? null, boards: [entry],
      });
    }
  }
  const result = [...groups.values()];
  const counts = new Map<string, number>();
  for (const group of result) counts.set(group.name, (counts.get(group.name) ?? 0) + 1);
  const reserved = new Set(result.map(group => group.name));
  return result.map(group => {
    if (counts.get(group.name)! <= 1 || group.projectId == null) return group;
    const base = `${group.name} · #${group.projectId}`;
    let name = base;
    let suffix = 2;
    while (reserved.has(name)) name = `${base} (${suffix++})`;
    reserved.add(name);
    return { ...group, name };
  });
}

/**
 * Право управления досками (GitLab #133) — для кнопок списка и доски.
 *
 * Сервер считает его на каждой доске (Board.canManage: администратор, создатель
 * доски, создатель её проекта) и проверяет каждое действие сам; здесь — только
 * чтобы не показывать кнопку, за которой ждёт отказ. Нет поля — старый ответ
 * сервера, кнопку оставляем.
 */
export function mayManageBoards(boards: readonly Pick<Board, 'canManage'>[]): boolean {
  return boards.every((b) => b.canManage !== false);
}

/**
 * Завести доску: администратор — где угодно; в проекте — ещё его создатель
 * (projectCanManageVisibility досок этого проекта); доску без проекта видят
 * все, поэтому её заводит только администратор.
 */
export function mayCreateBoardIn(
  group: Pick<BoardGroup, 'projectId' | 'boards'> | null, isManager: boolean,
): boolean {
  if (isManager) return true;
  if (!group || group.projectId == null) return false;
  return group.boards.some((b) => b.projectCanManageVisibility === true);
}

/** Псевдогруппа «Архив» в списке проектов: закрытые доски всех проектов. */
export const ARCHIVE_GROUP = '__archive__';

/** Минимум доски для раскладки по «открыто / в архиве». */
export interface GroupBoard {
  id: number;
  closedAt: string | null;
}

/**
 * Открытые доски проекта — то, что показывает список проекта.
 *
 * Закрытая доска жила в двух местах сразу: в списке проекта и в «Архиве»
 * (GitLab #138, 27 закрытых из 77 досок). Человек не понимал, архив это или
 * нет, и одно и то же искал дважды. Теперь её место — только «Архив».
 */
export function openBoardsOf<T extends GroupBoard>(boards: readonly T[]): T[] {
  return boards.filter((b) => !b.closedAt);
}

export interface ActiveGroupInput {
  /** Проект, выбранный щелчком; null — не выбирали. */
  picked: string | null;
  /** Проекты, которые сейчас видны в списке слева. */
  visibleNames: readonly string[];
  groups: ReadonlyArray<{ name: string; boards: readonly GroupBoard[] }>;
  activeBoardId: number | null;
}

/**
 * Какой пункт списка проектов подсвечен.
 *
 * Выбранный щелчком — если он ещё в списке. Иначе — тот, где лежит открытая
 * доска; а если доска закрыта, то «Архив»: в списке проекта её больше нет, и
 * подсветить проект значило бы показать столбик досок без открытой.
 */
export function resolveActiveGroup(input: ActiveGroupInput): string {
  const { picked, visibleNames, groups, activeBoardId } = input;
  if (picked === ARCHIVE_GROUP) return ARCHIVE_GROUP;
  if (picked !== null && visibleNames.includes(picked)) return picked;
  const group = groups.find((g) => g.boards.some((b) => b.id === activeBoardId));
  if (group?.boards.find((b) => b.id === activeBoardId)?.closedAt) return ARCHIVE_GROUP;
  return group?.name ?? visibleNames[0] ?? groups[0]?.name ?? '';
}

/**
 * Куда ведёт «Назад» из архива: в проект открытой доски, если он в списке,
 * иначе в первый проект. null — возвращаться некуда, проектов в списке нет.
 */
export function groupAfterArchive(input: Omit<ActiveGroupInput, 'picked'>): string | null {
  const { visibleNames, groups, activeBoardId } = input;
  const own = groups.find((g) => g.boards.some((b) => b.id === activeBoardId))?.name;
  if (own && visibleNames.includes(own)) return own;
  return visibleNames[0] ?? null;
}

/**
 * Проекты в порядке дерева: вложенный идёт сразу за родителем, глубина —
 * отступ в списке. Порядок верхнего уровня и порядок соседей сохраняется —
 * он личный. Родителя нет в этом же списке (другая папка, архив, не виден) —
 * проект остаётся на верхнем уровне: спрятать его было бы хуже, чем показать
 * без отступа. Круг в данных не зацикливает обход.
 */
export function projectsAsTree<T extends { projectId: number | null; parentId?: number | null }>(
  list: readonly T[],
): Array<{ group: T; depth: number }> {
  const ids = new Set(list.map((g) => g.projectId).filter((id): id is number => id != null));
  const children = new Map<number, T[]>();
  const roots: T[] = [];
  for (const g of list) {
    const parent = g.parentId ?? null;
    if (parent != null && parent !== g.projectId && ids.has(parent)) {
      children.set(parent, [...(children.get(parent) ?? []), g]);
    } else {
      roots.push(g);
    }
  }
  const out: Array<{ group: T; depth: number }> = [];
  const seen = new Set<T>();
  const walk = (g: T, depth: number): void => {
    if (seen.has(g)) return;
    seen.add(g);
    out.push({ group: g, depth });
    if (g.projectId != null) for (const child of children.get(g.projectId) ?? []) walk(child, depth + 1);
  };
  for (const g of roots) walk(g, 0);
  // Круг (A в B, B в A) корней не даёт — такие проекты показываем как есть.
  for (const g of list) walk(g, 0);
  return out;
}

/**
 * То же дерево, но продукт — заголовок своей группы (GitLab #386). Продукт без досок
 * или из другой папки строкой списка не бывает: тогда его проекты собираются под
 * подписью с его названием, на месте первого из них. Где продукта нет, порядок прежний.
 */
export function projectsUnderProducts<T extends { projectId: number | null; parentId?: number | null; product?: { id: number; title: string } | null }>(
  list: readonly T[],
): Array<{ group: T; depth: number; heading: string | null }> {
  const ids = new Set(list.map((g) => g.projectId));
  const blocks: Array<{ product: number | null; rows: Array<{ group: T; depth: number; heading: string | null }> }> = [];
  let current: (typeof blocks)[number] | null = null;
  for (const { group, depth } of projectsAsTree(list)) {
    if (depth === 0) {
      const product = group.product && !ids.has(group.product.id) ? group.product : null;
      current = product ? blocks.find((b) => b.product === product.id) ?? null : null;
      if (!current) { current = { product: product?.id ?? null, rows: [] }; blocks.push(current); }
      current.rows.push({ group, depth: product ? 1 : 0, heading: product && current.rows.length === 0 ? product.title : null });
    } else {
      current!.rows.push({ group, depth: depth + (current!.product === null ? 0 : 1), heading: null });
    }
  }
  return blocks.flatMap((b) => b.rows);
}
