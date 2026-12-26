// users.id — глобальный ключ пользователя, включая его аккаунт.
// Запуск одной задачи никогда не перезаписывает время старта другой.
export interface TimerScope { userId: number; recordId: number }

const prefix = 'avateam.timer.';
const changed = 'avateam:timer-change';
const fallback = new Map<string, number | null>();

function ownerPrefix(userId: number): string {
  return `${prefix}v2.${userId}.`;
}

function keyOf({ userId, recordId }: TimerScope): string {
  return ownerPrefix(userId) + recordId;
}

function read(key: string): number | null {
  if (fallback.has(key)) return fallback.get(key) ?? null;
  try {
    const at = Number(localStorage.getItem(key));
    return Number.isSafeInteger(at) && at > 0 && at <= Date.now() ? at : null;
  } catch { return null; }
}

export function runningSince(scope: TimerScope): number | null {
  return read(keyOf(scope));
}

// В прежнем формате владелец неизвестен: не включаем в поиск других таймеров.
export function legacyStart(recordId: number): number | null {
  return read(prefix + recordId);
}

export function hasAnotherTimer(scope: TimerScope): boolean {
  const owner = ownerPrefix(scope.userId);
  const ownKey = keyOf(scope);
  const other = (key: string) => key.startsWith(owner) && key !== ownKey
    && /^[1-9]\d*$/.test(key.slice(owner.length)) && read(key) != null;
  for (const key of fallback.keys()) if (other(key)) return true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && other(key)) return true;
    }
  } catch { /* Хранилище недоступно — учитываем только эту вкладку. */ }
  return false;
}

function write(key: string, value: number | null): void {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
    fallback.delete(key);
  } catch {
    // null подавляет старый запуск, если хранилище разрешило чтение, но не удаление.
    fallback.set(key, value);
  }
}

export function updateTimer(scope: TimerScope, at: number | null, restored = false): void {
  const key = keyOf(scope);
  write(key, at);
  // Сначала сохраняем новый ключ. При ошибке исходный таймер остаётся на устройстве.
  if (restored && !fallback.has(key)) write(prefix + scope.recordId, null);
  window.dispatchEvent(new Event(changed));
}

export function inMemoryOnly(scope: TimerScope): boolean {
  return fallback.has(keyOf(scope));
}

export function listenToTimers(refresh: () => void): () => void {
  const storage = (e: StorageEvent) => {
    if (e.key == null || e.key.startsWith(prefix)) refresh();
  };
  window.addEventListener('storage', storage);
  window.addEventListener(changed, refresh);
  window.addEventListener('focus', refresh);
  return () => {
    window.removeEventListener('storage', storage);
    window.removeEventListener(changed, refresh);
    window.removeEventListener('focus', refresh);
  };
}

// Для запуска блокируем лишь проверку и локальную запись. На время запроса
// остановки резервируем конкретную пару «пользователь — задача» без очереди.
async function withTimerLock(
  key: string, change: () => boolean | Promise<boolean>, skipBusy: boolean,
): Promise<boolean> {
  let locks: LockManager | undefined;
  try { locks = navigator.locks; } catch { /* закрытая вкладка или приватный режим */ }
  if (!locks) return change();
  let entered = false;
  try {
    return await locks.request(key, { ifAvailable: skipBusy }, lock => {
      if (!lock) return false;
      entered = true;
      return change();
    });
  } catch (error) {
    if (!entered && error instanceof DOMException && error.name === 'SecurityError') return change();
    throw error;
  }
}

export function changeTimers(change: () => boolean): Promise<boolean> {
  return withTimerLock('avateam.timer.change', change, false);
}

const pendingStops = new Set<string>();

/** До успешной записи исходная отметка остаётся видимой в каждой вкладке. */
export async function finishTimer(
  scope: TimerScope, from: number, save: () => boolean | Promise<boolean>,
): Promise<boolean> {
  const key = keyOf(scope);
  if (pendingStops.has(key)) return false;
  pendingStops.add(key);
  try {
    return await withTimerLock(key, async () => {
      if (runningSince(scope) !== from || !await save()) return false;
      return changeTimers(() => {
        if (runningSince(scope) !== from) return false;
        updateTimer(scope, null);
        return true;
      });
    }, true);
  } finally {
    pendingStops.delete(key);
  }
}
