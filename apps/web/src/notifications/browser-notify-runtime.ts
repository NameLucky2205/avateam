/**
 * Уведомления в браузере о новой задаче — побочные эффекты (жучок №77).
 *
 * Решения «что показывать» — в browser-notify.ts (покрыты тестами); здесь
 * Notification API, localStorage, звук и общее для тумблера и колокольчика
 * состояние.
 *
 * Разрешение браузера спрашиваем только по нажатию тумблера в настройках
 * уведомлений, не при загрузке: запрос без объяснения люди отклоняют не
 * читая, а отклонённое потом возвращается только через настройки сайта.
 */
import { ref } from 'vue';
import type { Notification as BellItem } from '../api';
import { toast } from '@/components/ui/sonner';
import { playBeep, primeBeep } from './beep';
import {
  baselineOf, buildMessages, deliveryMode, pickNewForBrowser, readEnabledPref, readShownIds,
  rememberShown, writeEnabledPref, writeShownIds,
  type BrowserMessage, type KeyValueStorage,
} from './browser-notify';
import { t } from '@/i18n';

export type BrowserPermission = 'unsupported' | 'default' | 'granted' | 'denied';

const ICON = '/favicon-96x96.png';
const TOAST_MS = 15_000;

function storage(): KeyValueStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // доступ к хранилищу запрещён (настройки браузера, приватный режим)
  }
}

/**
 * Конструктор системных уведомлений.
 *
 * Берём через window: в api.ts есть свой тип Notification (уведомление
 * колокольчика), и голое имя в файлах, которые его импортируют, путается.
 * Без HTTPS браузер API не даёт — считаем, что поддержки нет.
 */
function notificationCtor(): typeof window.Notification | null {
  if (typeof window === 'undefined' || !('Notification' in window) || !window.isSecureContext) return null;
  return window.Notification;
}

function readPermission(): BrowserPermission {
  const N = notificationCtor();
  return N ? N.permission : 'unsupported';
}

/** Включил ли человек уведомления в браузере (тумблер). Общее для всех экранов. */
export const browserNotifyEnabled = ref(readEnabledPref(storage()));
/** Что разрешил браузер. Перечитывается при показе настроек и при возврате на вкладку. */
export const browserNotifyPermission = ref<BrowserPermission>(readPermission());

/** Перечитать разрешение: его могли поменять в настройках сайта, не трогая страницу. */
export function refreshBrowserPermission(): void {
  browserNotifyPermission.value = readPermission();
}

/**
 * Включить по нажатию тумблера. Возвращает итоговое разрешение браузера:
 * включаем только при 'granted', иначе тумблер остаётся выключенным, а
 * экран настроек объясняет, что делать.
 */
export async function enableBrowserNotify(): Promise<BrowserPermission> {
  const N = notificationCtor();
  if (!N) {
    browserNotifyPermission.value = 'unsupported';
    disableBrowserNotify();
    return 'unsupported';
  }
  // Сначала звук: requestPermission уводит из обработчика клика, и после
  // ответа на запрос браузер уже не считает это действием человека.
  primeBeep();
  let permission: BrowserPermission = N.permission;
  if (permission === 'default') {
    try {
      permission = await N.requestPermission();
    } catch {
      permission = readPermission();
    }
  }
  browserNotifyPermission.value = permission;
  const ok = permission === 'granted';
  browserNotifyEnabled.value = ok;
  writeEnabledPref(storage(), ok);
  // Проверочный сигнал: человек сразу слышит, как это будет звучать.
  if (ok) playBeep();
  return permission;
}

export function disableBrowserNotify(): void {
  browserNotifyEnabled.value = false;
  writeEnabledPref(storage(), false);
}

export interface BrowserNotifierHandlers {
  /** Открыть запись (тот же путь, что клик по строке колокольчика). */
  openRecord: (recordId: number, ids: number[]) => void;
}

function showSystem(N: typeof window.Notification, msg: BrowserMessage, h: BrowserNotifierHandlers): void {
  const n = new N(msg.title, { body: msg.body, tag: msg.tag, icon: ICON });
  n.onclick = () => {
    window.focus();
    if (msg.recordId != null) h.openRecord(msg.recordId, msg.ids);
    n.close();
  };
}

function showToast(msg: BrowserMessage, h: BrowserNotifierHandlers): void {
  const recordId = msg.recordId;
  toast(msg.title, {
    description: msg.body,
    duration: TOAST_MS,
    action: recordId != null
      ? { label: t('Открыть'), onClick: () => h.openRecord(recordId, msg.ids) }
      : undefined,
  });
}

function deliver(messages: BrowserMessage[], h: BrowserNotifierHandlers, systemOnly = false): void {
  const N = notificationCtor();
  const mode = deliveryMode({
    visible: document.visibilityState === 'visible',
    focused: document.hasFocus(),
    permission: browserNotifyEnabled.value && N ? N.permission : 'unsupported',
  });
  for (const msg of messages) {
    if ((systemOnly || mode === 'system') && N) {
      try {
        showSystem(N, msg, h);
        continue;
      } catch {
        // Chrome на Android не даёт new Notification() без service worker —
        // показываем внутри страницы, чтобы задача не потерялась.
      }
    }
    if (!systemOnly) showToast(msg, h);
  }
}

export interface BrowserNotifier {
  /**
   * Обработать свежий ответ колокольчика. true — что-то показали и сигнал
   * уже сыгран (колокольчику свой звук включать не нужно).
   */
  handle: (items: readonly BellItem[], browserItems?: readonly BellItem[]) => boolean;
}

/**
 * Отслеживание новых назначений для одного колокольчика.
 *
 * Без дублей:
 *  - первый ответ после загрузки задаёт границу — всё, что было до неё, не
 *    показываем (иначе каждый вход высыпал бы старые назначения);
 *  - тумблер управляет только системными окнами; в приложении показываем тосты;
 *  - события из фона без разрешения показываем при возврате на вкладку;
 *  - показанные id помним в памяти вкладки и в localStorage (последние 200) —
 *    вторая открытая вкладка их не повторит; на гонку двух вкладок в одну
 *    секунду остаётся tag уведомления: браузер заменяет, а не дублирует.
 */
export function createBrowserNotifier(h: BrowserNotifierHandlers): BrowserNotifier {
  let baseline: number | null = null;
  const shownHere = new Set<number>();

  function handle(items: readonly BellItem[], browserItems?: readonly BellItem[]): boolean {
    const latest = Math.max(baselineOf(items), baselineOf(browserItems ?? []));
    const prev = baseline;
    if (prev === null) {
      baseline = latest;
      return false;
    }
    // Тосты в открытом приложении не требуют разрешения Notification API.
    // В фоне без разрешения ждём возврата на вкладку, не теряя новые события.
    const inApp = document.visibilityState === 'visible' && document.hasFocus();
    const canNotifySystem = browserNotifyEnabled.value && readPermission() === 'granted';
    if (!inApp && !canNotifySystem) return false;
    baseline = Math.max(prev, latest);

    const store = storage();
    const stored = readShownIds(store);
    const shown = new Set([...shownHere, ...stored]);
    // События без галочки «В приложении» не появляются в колокольчике и тостах.
    // При открытой вкладке не дублируем тост системным окном.
    const separate = canNotifySystem && browserItems != null;
    const fresh = inApp || !separate ? pickNewForBrowser(items, prev, shown) : [];
    fresh.forEach(item => shown.add(item.id));
    const system = separate ? pickNewForBrowser(browserItems, prev, shown, true) : [];
    if (!fresh.length && !system.length) return false;

    const ids = [...fresh, ...system].map((n) => n.id);
    ids.forEach((id) => shownHere.add(id));
    writeShownIds(store, rememberShown(stored, ids));

    if (fresh.length) deliver(buildMessages(fresh), h);
    if (system.length) {
      const bellIds = new Set(items.map(item => item.id));
      deliver(buildMessages(system, bellIds), h, true);
    }
    playBeep();
    return true;
  }

  return { handle };
}
