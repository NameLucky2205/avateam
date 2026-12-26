// Личные настройки верхней панели разделов: порядок групп и вкладок внутри них,
// какие вкладки скрыты и где человек был в каждой группе последним.
// Порядок и скрытые хранятся в localStorage и на сервере (ui-prefs), последний
// раздел — только в браузере: это след работы, а не настройка рабочего места.
// App.vue публикует сюда каталог доступных вкладок (те, к которым у
// пользователя есть доступ), а панель настроек и сама шапка читают отсюда.
//
// Почему не только drag на шапке: нативный HTML5-drag срабатывает лишь при сбросе
// точно на другую вкладку; сброс в пустое место порядок не сохранял. Стрелки в
// настройках — надёжный путь, а перетаскивание осталось как удобное дополнение.
//
// Порядок — один список ключей: группы (`group:sales`) и вкладки вперемешку.
// Ранги групп и вкладок считаются раздельно (nav-groups.ts), поэтому прежний
// плоский порядок вкладок, сохранённый до появления групп, продолжает работать
// внутри групп.

import { ref } from 'vue';
import { saveUiPrefs } from './ui-prefs';
import {
  buildNavGroups, mergeOrder, moveNavGroup, moveNavItem, orderOf, placeNavGroup,
  type NavGroup, type NavGroupKey,
} from './nav-groups';

const ORDER_KEY = 'avateam.nav-order';
const HIDDEN_KEY = 'avateam.nav-hidden';
const LAST_KEY = 'avateam.nav-last';

function read(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function readLast(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(
      Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'),
    );
  } catch {
    return {};
  }
}

/** Сохранённый порядок ключей (может содержать не все — новые уходят в конец). */
export const navOrder = ref<string[]>(read(ORDER_KEY));
/** Ключи скрытых вкладок. */
export const navHidden = ref<string[]>(read(HIDDEN_KEY));
/** Последний открытый раздел в каждой группе: ключ группы → ключ вкладки. */
export const navLast = ref<Record<string, string>>(readLast());

/** Вкладка каталога: base нужен типам записей, которых нет в NAV_GROUPS. */
export interface NavCatalogItem {
  key: string;
  label: string;
  base?: string | null;
}

/**
 * Каталог доступных вкладок, публикуется из App.vue: только те, к которым у
 * пользователя есть доступ. Панель настроек рисует именно его.
 */
export const navCatalog = ref<NavCatalogItem[]>([]);

function persistOrder(keys: string[]): void {
  navOrder.value = keys;
  localStorage.setItem(ORDER_KEY, JSON.stringify(keys));
  saveUiPrefs({ navOrder: keys });
}

function persistHidden(keys: string[]): void {
  navHidden.value = keys;
  localStorage.setItem(HIDDEN_KEY, JSON.stringify(keys));
  saveUiPrefs({ navHidden: keys });
}

/**
 * Применить настройки, пришедшие с сервера, не отправляя их обратно.
 * Вызывается один раз после входа: рабочее место должно выглядеть одинаково
 * на любом устройстве, а не только там, где его настраивали.
 */
export function applyServerNavPrefs(order?: string[], hidden?: string[]): void {
  if (Array.isArray(order)) {
    navOrder.value = order;
    try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)); } catch { /* приватный режим */ }
  }
  if (Array.isArray(hidden)) {
    navHidden.value = hidden;
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden)); } catch { /* приватный режим */ }
  }
}

/** Весь каталог по группам в личном порядке, вместе со скрытыми вкладками. */
export function catalogGroups(): NavGroup<NavCatalogItem>[] {
  return buildNavGroups(navCatalog.value, navOrder.value);
}

/**
 * Сохранить перестановку. Разделы, которых нет в каталоге этого устройства
 * (закрыты здесь, ещё не загрузились), сохраняют свои места — порядок общий
 * для всех устройств.
 */
function persistGroups(before: readonly NavGroup<NavCatalogItem>[], after: readonly NavGroup<NavCatalogItem>[]): void {
  if (after !== before) persistOrder(mergeOrder(navOrder.value, orderOf(after)));
}

/** Сдвинуть группу на шаг влево (−1) или вправо (+1). */
export function moveGroup(key: NavGroupKey, dir: -1 | 1): void {
  const groups = catalogGroups();
  persistGroups(groups, moveNavGroup(groups, key, dir));
}

/** Сдвинуть вкладку на шаг внутри её группы. */
export function moveItem(key: string, dir: -1 | 1): void {
  const groups = catalogGroups();
  persistGroups(groups, moveNavItem(groups, key, dir));
}

/** Перетаскивание группы в шапке: перед другой группой или в конец (before = null). */
export function dropGroup(dragged: NavGroupKey, before: NavGroupKey | null): void {
  const groups = catalogGroups();
  persistGroups(groups, placeNavGroup(groups, dragged, before));
}

export function isHidden(key: string): boolean {
  return navHidden.value.includes(key);
}

export function toggleHidden(key: string): void {
  persistHidden(isHidden(key) ? navHidden.value.filter((k) => k !== key) : [...navHidden.value, key]);
}

/** Показать все скрытые вкладки. */
export function resetHidden(): void {
  persistHidden([]);
}

/** Запомнить, где человек был в группе последним. */
export function rememberNavLast(group: NavGroupKey, key: string): void {
  if (navLast.value[group] === key) return;
  navLast.value = { ...navLast.value, [group]: key };
  try { localStorage.setItem(LAST_KEY, JSON.stringify(navLast.value)); } catch { /* приватный режим */ }
}
