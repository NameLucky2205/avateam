// Синхронизация настроек вида с сервером.
//
// Тема, акцент, порядок разделов и выбранная команда жили только в localStorage:
// на другом устройстве человек получал вид по умолчанию, а команда слетала на
// «Все» после каждого обновления вкладки — и до следующей правки фильтра он
// смотрел на чужие данные.
//
// localStorage остаётся кэшем первой отрисовки: он читается синхронно, до
// первого запроса. Сервер — источник правды: его ответ применяется поверх.
import { req } from './http';

export interface UiPrefs {
  /** 'light' | 'dark' | 'system' */
  theme?: string;
  /** Цвет акцента (hex). */
  accent?: string;
  /** Порядок ключей разделов в шапке. */
  navOrder?: string[];
  /** Скрытые разделы шапки. */
  navHidden?: string[];
  /** Выбранная команда (null — все команды). */
  teamId?: number | null;
  /** Избранные проекты списка досок (ключи из dev/board-prefs). */
  devFavProjects?: string[];
  /** Личный порядок проектов в списке досок. */
  devProjectOrder?: string[];
  /** Личный порядок досок внутри проекта: ключ проекта → id досок. */
  devBoardOrder?: Record<string, number[]>;
  /** Личные папки проектов: ключ проекта → имя папки (жучок №52). */
  devProjectFolders?: Record<string, string>;
  /** Свёрнутые папки проектов. */
  devFoldersCollapsed?: string[];
  /** «Разбор»: доска, которую человек в последний раз выбрал для проекта (ключ проекта → id доски). */
  devIntakeBoards?: Record<string, number>;
  /** «Разработка»: проект, в котором человек работал последним (id записи). */
  devLastProject?: number | null;
  /** «Разработка»: раскрыта ли левая панель проектов и досок. */
  devSidebarOpen?: boolean;
}

/** Отправку склеиваем: смена темы и акцента подряд не должна дать два запроса. */
const SAVE_DEBOUNCE_MS = 400;
let pending: UiPrefs = {};
let timer: ReturnType<typeof setTimeout> | null = null;

export async function loadUiPrefs(): Promise<UiPrefs> {
  try {
    return await req<UiPrefs>('/api/me/ui-prefs');
  } catch {
    // Настройки вида — не то, ради чего стоит показывать ошибку: остаётся
    // локальный кэш, а следующая правка попробует сохранить снова.
    return {};
  }
}

export function saveUiPrefs(patch: UiPrefs): void {
  pending = { ...pending, ...patch };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    const body = pending;
    pending = {};
    timer = null;
    void req<UiPrefs>('/api/me/ui-prefs', { method: 'PATCH', body: JSON.stringify(body) })
      .catch(() => { /* см. выше: молча, вид не ломается */ });
  }, SAVE_DEBOUNCE_MS);
}
