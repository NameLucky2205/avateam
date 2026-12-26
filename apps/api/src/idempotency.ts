/**
 * Повтор одного и того же запроса создаёт одну запись, а не две.
 *
 * Двойной клик «Создать» отправлял два POST /api/records, и появлялись две
 * одинаковые записи (#60817 и #60818, GitLab #112). Кнопку блокирует фронт,
 * но это не спасает от повторной отправки сетью и от второй вкладки той же
 * формы. Клиент кладёт в заголовок Idempotency-Key ключ формы: повтор с тем
 * же ключом получает ту же запись, пока первый ещё выполняется — ждёт его.
 *
 * Хранилище — в памяти процесса: API на проде один процесс (контейнер
 * avateam). Запросы без ключа (MCP, сценарии, старые клиенты) идут как раньше.
 */

export const IDEMPOTENCY_HEADER = 'idempotency-key';
/** Сколько помним ключ: дольше, чем живёт открытая форма с повтором сети. */
export const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
/** Потолок памяти: старые ключи вытесняются первыми. */
const MAX_ENTRIES = 5000;
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

interface Entry {
  at: number;
  fingerprint: string;
  result: Promise<unknown>;
}

const store = new Map<string, Entry>();

/** Ключ из заголовка; мусор и пустота — как будто ключа нет. */
export function parseIdempotencyKey(raw: unknown): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && KEY_RE.test(v.trim()) ? v.trim() : null;
}

function prune(now: number): void {
  for (const [k, e] of store) {
    if (now - e.at <= IDEMPOTENCY_TTL_MS && store.size <= MAX_ENTRIES) break;
    store.delete(k);
  }
}

export interface OnceResult<T> {
  value: T;
  /** true — это повтор: отдан результат первого запроса. */
  replayed: boolean;
}

/**
 * Выполнить fn один раз на (scope, key). scope — кто и что делает
 * («аккаунт:пользователь:маршрут»): чужой ключ чужому не отдаёт результат.
 * Тот же ключ с другими данными — ошибка 422, а не подмена ответа.
 * Неудача первого запроса ключ освобождает: исправленная форма уйдёт заново.
 */
export async function runOnce<T>(
  scope: string, key: string | null, fingerprint: string, fn: () => Promise<T>, now = Date.now(),
): Promise<OnceResult<T>> {
  if (!key) return { value: await fn(), replayed: false };
  prune(now);
  const id = `${scope}:${key}`;
  const prev = store.get(id);
  if (prev && now - prev.at <= IDEMPOTENCY_TTL_MS) {
    if (prev.fingerprint !== fingerprint) {
      throw Object.assign(new Error('Повтор запроса с другими данными — обновите форму и отправьте снова'), { status: 422 });
    }
    return { value: (await prev.result) as T, replayed: true };
  }
  const result = fn();
  store.set(id, { at: now, fingerprint, result });
  try {
    return { value: await result, replayed: false };
  } catch (e) {
    if (store.get(id)?.result === result) store.delete(id);
    throw e;
  }
}

/** Для тестов: забыть все ключи. */
export function resetIdempotencyForTests(): void {
  store.clear();
}
