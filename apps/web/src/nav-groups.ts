// Группы верхней строки разделов.
//
// К ноябрю 2026 в шапке у владельца было 20 вкладок: «Обзор», девять типов
// записей и десять разделов. В окне 1792 px помещалось около девяти — остальное
// уезжало в «Ещё», и раздел выглядел так, будто его нет. При этом вкладки
// дублировали друг друга по смыслу: «Договор» и «Документооборот», «Встреча» и
// «Календарь», «Обращение» и очередь поддержки в «Каналах». Решение владельца
// 22.11.2026 — группы; внутри группы разделы открываются из списка. Почту,
// обращения и базу знаний он в тот же день велел держать порознь: личная
// переписка, очередь поддержки и справочник — разная работа, а в общей
// «Связи» почта пряталась за стрелкой.
//
// Здесь только данные и порядок, без Vue: шапка (App.vue) и настройка панели
// (TopBarPanel.vue) раскладывают вкладки одной и той же функцией.

import { i18n, t } from '@/i18n';

export type NavGroupKey =
  | 'overview' | 'work' | 'sales' | 'docs' | 'mail' | 'support' | 'knowledge' | 'dev' | 'analytics';

export interface NavGroupDef {
  key: NavGroupKey;
  label: string;
  /** Ключи вкладок группы в порядке по умолчанию. */
  items: readonly string[];
}

/**
 * Группы и их состав. Типы записей заводятся только миграциями — новый тип
 * добавляется сюда тем же MR; не добавили — его разложит groupOf по основе.
 */
export const NAV_GROUPS: readonly NavGroupDef[] = [
  { key: 'overview', label: i18n('Обзор'), items: ['overview', 'chronicle'] },
  { key: 'work', label: i18n('Задачи'), items: ['type:task', 'type:project', 'calendar', 'type:meeting'] },
  { key: 'sales', label: i18n('Продажи'), items: ['type:deal', 'type:lead', 'type:contact', 'type:counterparty'] },
  { key: 'docs', label: i18n('Документы'), items: ['documents', 'type:contract'] },
  { key: 'mail', label: i18n('Почта'), items: ['mail'] },
  // «Каналы» — к обращениям: входящие из мессенджеров становятся обращениями,
  // и очередь поддержки живёт там же (маршруты /helpdesk в разделе channels).
  { key: 'support', label: i18n('Обращения'), items: ['type:ticket', 'channels'] },
  { key: 'knowledge', label: i18n('База знаний'), items: ['knowledge'] },
  { key: 'dev', label: i18n('Разработка'), items: ['dev'] },
  { key: 'analytics', label: i18n('Аналитика'), items: ['reports', 'finance'] },
];

/**
 * Разделы вне строки: «Ассистент» открывается кнопкой ✦ справа (там же, где
 * быстрый вопрос), «Админ» — из меню аватара, где он и так был.
 */
const OFF_BAR_KEYS: ReadonlySet<string> = new Set(['assistant', 'admin']);

const GROUP_OF_ITEM: ReadonlyMap<string, NavGroupKey> = new Map(
  NAV_GROUPS.flatMap((g) => g.items.map((item): [string, NavGroupKey] => [item, g.key])),
);
const DEFAULT_GROUP_RANK: ReadonlyMap<string, number> = new Map(NAV_GROUPS.map((g, i) => [g.key, i]));
const DEFAULT_ITEM_RANK: ReadonlyMap<string, number> = new Map(
  NAV_GROUPS.flatMap((g) => g.items.map((item, i): [string, number] => [item, i])),
);

/**
 * Откуда группа выделилась. С 22.11.2026 до раздела почты, обращений и базы
 * знаний на проде жила общая «Связь» (group:comms), и тот, кто успел её
 * передвинуть, хранит её место. Без этой связки три новые группы уехали бы в
 * конец строки, потому что своих мест в личном порядке у них ещё нет.
 */
const FORMER_GROUP: Readonly<Partial<Record<NavGroupKey, string>>> = {
  mail: 'comms',
  support: 'comms',
  knowledge: 'comms',
};

/** Ключ группы в личном порядке (nav-prefs хранит группы и вкладки одним списком). */
export function groupOrderKey(group: NavGroupKey): string {
  return `group:${group}`;
}

/**
 * Группа вкладки. null — вкладке не место в строке разделов.
 *
 * Незнакомый раздел или тип не прячется, а встаёт в «Задачи»: молча исчезнуть
 * из шапки хуже, чем оказаться не в той группе.
 */
export function groupOf(key: string, base?: string | null): NavGroupKey | null {
  if (OFF_BAR_KEYS.has(key)) return null;
  const known = GROUP_OF_ITEM.get(key);
  if (known) return known;
  if (key.startsWith('type:') && base === 'contact') return 'sales';
  return 'work';
}

export interface NavItemLike {
  key: string;
  /** Основа типа записи (task, contact, project) — для типов, которых нет в NAV_GROUPS. */
  base?: string | null;
}

export interface NavGroup<T extends NavItemLike> {
  key: NavGroupKey;
  label: string;
  items: T[];
}

const LAST = Number.MAX_SAFE_INTEGER;

/** Сравнить ранги по очереди: личный порядок, затем порядок по умолчанию. */
function compareRanks(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i += 1) {
    const d = (a[i] ?? LAST) - (b[i] ?? LAST);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Разложить вкладки по группам.
 *
 * Порядок групп и вкладок внутри — личный (order), а чего в нём нет — по
 * умолчанию из NAV_GROUPS. Скрытые вкладки выпадают, группа без вкладок не
 * показывается. Входные массивы не меняются.
 */
export function buildNavGroups<T extends NavItemLike>(
  tabs: readonly T[],
  order: readonly string[],
  hidden: readonly string[] = [],
): NavGroup<T>[] {
  const personal = new Map(order.map((k, i): [string, number] => [k, i]));
  const hiddenSet = new Set(hidden);
  const source = new Map(tabs.map((t, i): [string, number] => [t.key, i]));
  const itemRank = (key: string): number[] =>
    [personal.get(key) ?? LAST, DEFAULT_ITEM_RANK.get(key) ?? LAST, source.get(key) ?? LAST];
  const former = (key: NavGroupKey): number | undefined => {
    const old = FORMER_GROUP[key];
    return old === undefined ? undefined : personal.get(`group:${old}`);
  };
  const groupRank = (key: NavGroupKey): number[] =>
    [personal.get(groupOrderKey(key)) ?? former(key) ?? LAST, DEFAULT_GROUP_RANK.get(key) ?? LAST];

  return [...NAV_GROUPS]
    .sort((a, b) => compareRanks(groupRank(a.key), groupRank(b.key)))
    .map((def): NavGroup<T> => {
      const items = tabs
        .filter((t) => !hiddenSet.has(t.key) && groupOf(t.key, t.base) === def.key)
        .sort((a, b) => compareRanks(itemRank(a.key), itemRank(b.key)));
      return { key: def.key, label: t(def.label), items };
    })
    .filter((g) => g.items.length > 0);
}

/** Полный личный порядок: каждая группа, за ней её вкладки. */
export function orderOf<T extends NavItemLike>(groups: readonly NavGroup<T>[]): string[] {
  return groups.flatMap((g) => [groupOrderKey(g.key), ...g.items.map((t) => t.key)]);
}

/**
 * Влить новый порядок в сохранённый, не теряя чужих ключей.
 *
 * Порядок один на все устройства (ui-prefs), а каталог у каждого свой: на
 * ноутбуке «Финансы» закрыты или типы ещё не загрузились. Новый порядок знает
 * только то, что видно здесь; остальные ключи остаются на своих местах, а
 * известные заполняют свои места в новом порядке. Новые ключи — в конец.
 */
export function mergeOrder(previous: readonly string[], next: readonly string[]): string[] {
  const known = new Set(next);
  let i = 0;
  const merged = previous.map((key) => (known.has(key) && i < next.length ? next[i++]! : key));
  return [...merged, ...next.slice(i)];
}

function swapped<T>(list: readonly T[], i: number, j: number): T[] {
  const next = [...list];
  next[i] = list[j]!;
  next[j] = list[i]!;
  return next;
}

/** Сдвинуть группу на шаг. За краем — тот же массив, без копии. */
export function moveNavGroup<T extends NavItemLike>(
  groups: readonly NavGroup<T>[], key: NavGroupKey, dir: -1 | 1,
): readonly NavGroup<T>[] {
  const i = groups.findIndex((g) => g.key === key);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= groups.length) return groups;
  return swapped(groups, i, j);
}

/** Сдвинуть вкладку на шаг — только среди вкладок её группы. */
export function moveNavItem<T extends NavItemLike>(
  groups: readonly NavGroup<T>[], itemKey: string, dir: -1 | 1,
): readonly NavGroup<T>[] {
  const gi = groups.findIndex((g) => g.items.some((t) => t.key === itemKey));
  if (gi < 0) return groups;
  const group = groups[gi]!;
  const i = group.items.findIndex((t) => t.key === itemKey);
  const j = i + dir;
  if (j < 0 || j >= group.items.length) return groups;
  return groups.map((g, k) => (k === gi ? { ...g, items: swapped(g.items, i, j) } : g));
}

/** Перетаскивание в шапке: поставить группу перед другой (before = null — в конец). */
export function placeNavGroup<T extends NavItemLike>(
  groups: readonly NavGroup<T>[], dragged: NavGroupKey, before: NavGroupKey | null,
): readonly NavGroup<T>[] {
  if (dragged === before) return groups;
  const moving = groups.find((g) => g.key === dragged);
  if (!moving) return groups;
  const rest = groups.filter((g) => g.key !== dragged);
  const at = before === null ? -1 : rest.findIndex((g) => g.key === before);
  return at < 0 ? [...rest, moving] : [...rest.slice(0, at), moving, ...rest.slice(at)];
}

/**
 * Куда ведёт нажатие на группу: в раздел, где человек был в ней последним, —
 * чтобы группа не стоила лишнего клика тому, кто живёт в одном разделе. Если
 * его больше нет в группе (скрыт, закрыт доступ) — в первый.
 */
export function groupTarget<T extends NavItemLike>(group: NavGroup<T>, lastKey: string | undefined): T | undefined {
  return group.items.find((t) => t.key === lastKey) ?? group.items[0];
}

const ROLE_FALLBACK_KEYS: Readonly<Record<string, readonly string[]>> = {
  'dev-role': ['dev', 'type:task', 'type:project', 'calendar'],
  'support-l1': ['type:ticket', 'channels', 'mail'],
  'support-l2': ['type:ticket', 'channels', 'dev', 'mail'],
  'sales-role': ['type:deal', 'type:lead', 'documents', 'mail'],
};

export interface FallbackNavOptions {
  /** Доступные пользователю вкладки (уже отфильтрованы по правам на типы и разделам). */
  accessibleTabs: readonly NavItemLike[];
  /** Видимые группы шапки (в личном порядке пользователя). */
  navGroups?: readonly NavGroup<NavItemLike>[];
  /** Ключ назначенной роли прав доступа (`dev-role`, `support-l1`, `support-l2`, `sales-role`). */
  permissionRoleKey?: string | null;
}

/**
 * Выбрать первый реально доступный раздел при откате или первом входе с ограниченной ролью,
 * чтобы пользователь никогда не застревал на закрытом `type:task`.
 */
export function pickFallbackNavKey(options: FallbackNavOptions): string {
  const allowed = new Set(options.accessibleTabs.map((t) => t.key));
  if (allowed.has('overview')) return 'overview';

  const roleKey = options.permissionRoleKey?.trim();
  if (roleKey && Object.hasOwn(ROLE_FALLBACK_KEYS, roleKey)) {
    for (const candidate of ROLE_FALLBACK_KEYS[roleKey]!) {
      if (allowed.has(candidate)) return candidate;
    }
  }

  if (allowed.has('type:task')) return 'type:task';

  const firstGroupItem = options.navGroups?.find((g) => g.items.length > 0)?.items[0];
  if (firstGroupItem && allowed.has(firstGroupItem.key)) return firstGroupItem.key;

  const firstTab = options.accessibleTabs[0];
  if (firstTab) return firstTab.key;

  return 'about';
}
