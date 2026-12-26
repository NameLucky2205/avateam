// Хранилище личной раскладки списка досок: избранные проекты, порядок проектов,
// порядок досок внутри проекта.
//
// Устроено как nav-prefs: localStorage — кэш первой отрисовки (читается
// синхронно, до запроса), сервер (user_ui_prefs) — источник правды. Раскладка
// обязана переезжать между устройствами: человек настраивает рабочее место, а
// не вкладку браузера.

import { ref } from 'vue';
import { saveUiPrefs, type UiPrefs } from '../ui-prefs';
import { legacyNamesToKeys, type ProjectLike } from './board-prefs';

const FAV_KEY = 'avateam.dev.fav-projects';
const ORDER_KEY = 'avateam.dev.project-order';
const BOARD_ORDER_KEY = 'avateam.dev.board-order';
const FOLDERS_KEY = 'avateam.dev.project-folders';
const COLLAPSED_KEY = 'avateam.dev.folders-collapsed';
const INTAKE_BOARDS_KEY = 'avateam.dev.intake-boards';
const LAST_PROJECT_KEY = 'avateam.dev.last-project';
const SIDEBAR_OPEN_KEY = 'avateam.dev.sidebar-open';

function readSidebarOpen(): boolean | null {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SIDEBAR_OPEN_KEY) ?? 'null');
    return typeof v === 'boolean' ? v : null;
  } catch {
    return null;
  }
}

function cleanProjectId(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : null;
}

function readLastProject(): number | null {
  try {
    return cleanProjectId(JSON.parse(localStorage.getItem(LAST_PROJECT_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

function readIntakeBoards(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(INTAKE_BOARDS_KEY) ?? '{}');
    return cleanIntakeBoards(v);
  } catch {
    return {};
  }
}

function cleanIntakeBoards(v: unknown): Record<string, number> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, number> = {};
  for (const [key, id] of Object.entries(v as Record<string, unknown>)) {
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) out[key] = id;
  }
  return out;
}

function readStrings(key: string): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function readBoardOrder(): Record<string, number[]> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(BOARD_ORDER_KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, number[]> = {};
    for (const [key, ids] of Object.entries(v as Record<string, unknown>)) {
      if (Array.isArray(ids)) out[key] = ids.filter((x): x is number => typeof x === 'number');
    }
    return out;
  } catch {
    return {};
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* приватный режим — настройка просто не кэшируется, сервер её всё равно помнит */
  }
}

/** Ключ проекта → имя личной папки. Пусто — проект лежит вне папок. */
function readFolders(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [key, name] of Object.entries(v as Record<string, unknown>)) {
      if (typeof name === 'string' && name.trim()) out[key] = name;
    }
    return out;
  } catch {
    return {};
  }
}

/** Ключи избранных проектов. */
export const favProjects = ref<string[]>(readStrings(FAV_KEY));
/** Личные папки проектов (жучок №52). */
export const projectFolders = ref<Record<string, string>>(readFolders());
/** Свёрнутые папки — состояние вида, переезжает вместе с остальной раскладкой. */
export const collapsedFolders = ref<string[]>(readStrings(COLLAPSED_KEY));
/** Личный порядок проектов (ключи). */
export const projectOrder = ref<string[]>(readStrings(ORDER_KEY));
/** Личный порядок досок: ключ проекта → id досок. */
export const boardOrder = ref<Record<string, number[]>>(readBoardOrder());

/** «Разбор»: последняя выбранная человеком доска проекта (ключ проекта → id доски). */
export const intakeBoards = ref<Record<string, number>>(readIntakeBoards());

/** Запомнить выбор доски для одного проекта, не трогая остальные. */
export function setIntakeBoard(projectKey: string, boardId: number): void {
  if (intakeBoards.value[projectKey] === boardId) return;
  const next = { ...intakeBoards.value, [projectKey]: boardId };
  intakeBoards.value = next;
  write(INTAKE_BOARDS_KEY, next);
  saveUiPrefs({ devIntakeBoards: next });
}

/** Проект, в котором человек работал последним: с него раздел открывается без ссылки. */
export const lastProject = ref<number | null>(readLastProject());

export function setLastProject(projectId: number): void {
  if (lastProject.value === projectId) return;
  lastProject.value = projectId;
  write(LAST_PROJECT_KEY, projectId);
  saveUiPrefs({ devLastProject: projectId });
}

/** Раскрыта ли левая панель проектов и досок в «Разработке»; null — выбор ещё не делали. */
export const devSidebarOpen = ref<boolean | null>(readSidebarOpen());

export function setDevSidebarOpen(open: boolean): void {
  if (devSidebarOpen.value === open) return;
  devSidebarOpen.value = open;
  write(SIDEBAR_OPEN_KEY, open);
  saveUiPrefs({ devSidebarOpen: open });
}

export function setFavProjects(keys: string[]): void {
  favProjects.value = keys;
  write(FAV_KEY, keys);
  saveUiPrefs({ devFavProjects: keys });
}

export function setProjectOrder(keys: string[]): void {
  projectOrder.value = keys;
  write(ORDER_KEY, keys);
  saveUiPrefs({ devProjectOrder: keys });
}

/** Запомнить порядок досок одного проекта, не трогая остальные. */
export function setBoardOrder(projectKey: string, ids: number[]): void {
  const next = { ...boardOrder.value, [projectKey]: ids };
  boardOrder.value = next;
  write(BOARD_ORDER_KEY, next);
  saveUiPrefs({ devBoardOrder: next });
}

export function setProjectFolders(folders: Record<string, string>): void {
  projectFolders.value = folders;
  write(FOLDERS_KEY, folders);
  saveUiPrefs({ devProjectFolders: folders });
}

export function setCollapsedFolders(names: string[]): void {
  collapsedFolders.value = names;
  write(COLLAPSED_KEY, names);
  saveUiPrefs({ devFoldersCollapsed: names });
}

/** Применить пришедшее с сервера, не отправляя обратно. */
export function applyServerBoardPrefs(prefs: UiPrefs): void {
  if (Array.isArray(prefs.devFavProjects)) {
    favProjects.value = prefs.devFavProjects;
    write(FAV_KEY, prefs.devFavProjects);
  }
  if (Array.isArray(prefs.devProjectOrder)) {
    projectOrder.value = prefs.devProjectOrder;
    write(ORDER_KEY, prefs.devProjectOrder);
  }
  if (prefs.devBoardOrder && typeof prefs.devBoardOrder === 'object') {
    boardOrder.value = prefs.devBoardOrder;
    write(BOARD_ORDER_KEY, prefs.devBoardOrder);
  }
  if (prefs.devProjectFolders && typeof prefs.devProjectFolders === 'object') {
    projectFolders.value = prefs.devProjectFolders;
    write(FOLDERS_KEY, prefs.devProjectFolders);
  }
  if (Array.isArray(prefs.devFoldersCollapsed)) {
    collapsedFolders.value = prefs.devFoldersCollapsed;
    write(COLLAPSED_KEY, prefs.devFoldersCollapsed);
  }
  if (prefs.devIntakeBoards && typeof prefs.devIntakeBoards === 'object') {
    intakeBoards.value = cleanIntakeBoards(prefs.devIntakeBoards);
    write(INTAKE_BOARDS_KEY, intakeBoards.value);
  }
  const project = cleanProjectId(prefs.devLastProject);
  if (project != null) {
    lastProject.value = project;
    write(LAST_PROJECT_KEY, project);
  }
  if (typeof prefs.devSidebarOpen === 'boolean') {
    devSidebarOpen.value = prefs.devSidebarOpen;
    write(SIDEBAR_OPEN_KEY, prefs.devSidebarOpen);
  }
}

/**
 * Перенести раскладку, сохранённую в браузере по ИМЕНАМ проектов, на ключи.
 *
 * Старые ключи localStorage хранили имена: переименование проекта теряло и
 * избранное, и порядок. Переносим один раз, когда список проектов уже
 * загружен (раньше имя не с чем сопоставить), и только если человек ещё не
 * раскладывал ничего на новом месте — иначе затрём свежую настройку старой.
 */
export function migrateLegacyNames(groups: readonly ProjectLike[]): void {
  if (groups.length === 0) return;
  const legacyFav = readStrings(FAV_KEY).filter((k) => !isKey(k));
  const legacyOrder = readStrings(ORDER_KEY).filter((k) => !isKey(k));

  if (legacyFav.length > 0 && !favProjects.value.some(isKey)) {
    setFavProjects(legacyNamesToKeys(legacyFav, groups));
  }
  if (legacyOrder.length > 0 && !projectOrder.value.some(isKey)) {
    setProjectOrder(legacyNamesToKeys(legacyOrder, groups));
  }
}

/**
 * Отличить ключ от имени проекта, сохранённого прежней версией.
 *
 * Проверять по первой букве нельзя: проект вполне может называться «project
 * Икс», и его имя не перестаёт быть именем от того, что начинается с «p».
 */
function isKey(value: string): boolean {
  return /^p\d+$/.test(value) || value.startsWith('n:');
}
