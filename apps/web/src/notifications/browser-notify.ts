/**
 * Уведомления в браузере о новой задаче — чистая логика отбора (жучок №77).
 *
 * Было: о поставленной задаче человек узнавал по красной цифре на колокольчике,
 * и только если смотрел на вкладку AVATEAM. Разработчик, сидящий в редакторе,
 * пропускал задачу на часы.
 * Стало: новое непрочитанное уведомление «вам поставили задачу» показывается
 * системным уведомлением браузера со звуком.
 *
 * Здесь только решения «что показать и как» — без DOM, Notification API и
 * таймеров, чтобы их можно было проверить тестами. Побочные эффекты — в
 * browser-notify-runtime.ts.
 */
import type { Notification as BellItem } from '../api';
import { i18n, t as tr } from '@/i18n';

/** События по задачам и разработке, которые требуют внимания получателя. */
export const BROWSER_NOTIFY_TYPES: ReadonlySet<string> = new Set([
  'assigned', 'comment', 'mention', 'status',
  'task_returned', 'blocker_resolved', 'decision_needed', 'pipeline_failed', 'release_at_risk',
]);

/** Сколько уведомлений из колокольчика показывать до перехода к сводке. */
export const MAX_INDIVIDUAL = 3;

/** Сколько id показанных помнить в localStorage (дольше хранить незачем). */
export const SHOWN_IDS_LIMIT = 200;

export const PREF_KEY = 'avateam:browser-notify';
export const SHOWN_KEY = 'avateam:browser-notify-shown';

/** Минимальный интерфейс хранилища: в тестах — объект, в браузере — localStorage. */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Граница «пришло до загрузки страницы»: наибольший id в первом ответе.
 *
 * Сравниваем id, а не createdAt: id монотонен на сервере и не зависит от часов
 * на машине пользователя. Пустой список — граница 0, и всё, что придёт потом,
 * новое.
 */
export function baselineOf(items: readonly BellItem[]): number {
  return items.reduce((max, n) => (n.id > max ? n.id : max), 0);
}

/**
 * Что из пришедшего показать в браузере.
 *
 * baseline = null — первого успешного ответа ещё не было, показывать нечего:
 * иначе каждый вход в систему высыпал бы пачку старых назначений.
 * Возвращает от старых к новым — в том порядке, в каком всё произошло.
 */
export function pickNewForBrowser(
  items: readonly BellItem[],
  baseline: number | null,
  shown: ReadonlySet<number>,
  selectedByUser = false,
): BellItem[] {
  if (baseline === null) return [];
  return items
    .filter((n) => !n.read && n.id > baseline && !shown.has(n.id) && (selectedByUser || BROWSER_NOTIFY_TYPES.has(n.type)))
    .sort((a, b) => a.id - b.id);
}

/** Добавить показанные id, оставив только последние limit штук. Исходный массив не трогаем. */
export function rememberShown(prev: readonly number[], added: readonly number[], limit = SHOWN_IDS_LIMIT): number[] {
  const merged = [...prev.filter((id) => !added.includes(id)), ...added];
  return merged.slice(Math.max(0, merged.length - limit));
}

/** Прочитать id показанных. Мусор в хранилище — не повод падать: начинаем с чистого листа. */
export function readShownIds(storage: KeyValueStorage | null): number[] {
  try {
    const raw = storage?.getItem(SHOWN_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0);
  } catch {
    return [];
  }
}

export function writeShownIds(storage: KeyValueStorage | null, ids: readonly number[]): void {
  try {
    storage?.setItem(SHOWN_KEY, JSON.stringify(ids.slice(-SHOWN_IDS_LIMIT)));
  } catch {
    // Приватный режим или переполненное хранилище: дубли отсечёт память вкладки
    // и tag уведомления — браузер заменяет уведомление с тем же tag.
  }
}

export function readEnabledPref(storage: KeyValueStorage | null): boolean {
  try {
    return storage?.getItem(PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeEnabledPref(storage: KeyValueStorage | null, enabled: boolean): void {
  try {
    storage?.setItem(PREF_KEY, enabled ? '1' : '0');
  } catch {
    // Не сохранилось — включено до перезагрузки страницы; хуже не станет.
  }
}

export type DeliveryMode = 'system' | 'toast';

/**
 * Как доставить: системным уведомлением или тостом внутри страницы.
 *
 * Человек смотрит на вкладку (видна и в фокусе) — системное окно поверх неё
 * лишнее: macOS и Windows показали бы его в углу экрана, дублируя то, что и
 * так на виду. Тогда — тост в приложении и звук. Вкладка в фоне или окно
 * без фокуса — системное уведомление. Разрешения нет (отозвали в настройках
 * браузера) — тоже тост: увидит, когда вернётся.
 */
export function deliveryMode(opts: { visible: boolean; focused: boolean; permission: string }): DeliveryMode {
  if (opts.permission !== 'granted') return 'toast';
  return opts.visible && opts.focused ? 'toast' : 'system';
}

export interface BrowserMessage {
  /** Tag системного уведомления: одинаковый tag браузер заменяет, а не дублирует (несколько вкладок). */
  tag: string;
  title: string;
  body: string;
  recordId: number | null;
  /** id уведомлений колокольчика, которые покрывает это сообщение. */
  ids: number[];
}

/** Обрезать длинный текст: системное окно всё равно покажет две-три строки. */
function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

const TITLE_MAX = 120;
const BODY_MAX = 200;
const EVENT_TITLES: Record<string, string> = {
  assigned: i18n('Новая задача'),
  comment: i18n('Новый комментарий'),
  mention: i18n('Вас упомянули'),
  status: i18n('Изменение статуса задачи'),
  task_returned: i18n('Возврат с проверки'),
  blocker_resolved: i18n('Блокер снят'),
  decision_needed: i18n('Нужно решение'),
  pipeline_failed: i18n('Пайплайн упал'),
  release_at_risk: i18n('Релиз под угрозой'),
};

/**
 * В сводку можно свернуть лишь события, доступные в колокольчике. Для остальных
 * системное окно остаётся единственным способом открыть запись.
 */
export function buildMessages(items: readonly BellItem[], bellIds?: ReadonlySet<number>): BrowserMessage[] {
  const direct: BellItem[] = [];
  const rest: BellItem[] = [];
  for (const item of items) {
    if (direct.length < MAX_INDIVIDUAL || (bellIds && !bellIds.has(item.id))) direct.push(item);
    else rest.push(item);
  }
  const individual = direct.map((n) => ({
    tag: `avateam-notification-${n.id}`,
    title: clip(n.recordTitle?.trim() || (EVENT_TITLES[n.type] ? tr(EVENT_TITLES[n.type]!) : tr('Уведомление')), TITLE_MAX),
    body: clip(n.text, BODY_MAX),
    recordId: n.recordId,
    ids: [n.id],
  }));
  if (!rest.length) return individual;
  const summary: BrowserMessage = {
    tag: `avateam-notification-more-${rest.at(-1)?.id ?? 0}`,
    title: tr('Ещё уведомлений: {v0}', { v0: rest.length }),
    body: tr('Откройте колокольчик в Team ERP, чтобы посмотреть все.'),
    recordId: null,
    ids: rest.map((n) => n.id),
  };
  return [...individual, summary];
}
