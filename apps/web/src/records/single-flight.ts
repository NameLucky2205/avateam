import { ref, type Ref } from 'vue';

/**
 * Отправка формы — одна за раз.
 *
 * «Создать» не знало, что запрос уже идёт: быстрый двойной клик слал два
 * POST и давал две одинаковые записи (#60817, #60818 — GitLab #112).
 * Пока первый вызов не завершился, повторные игнорируются, а busy держит
 * кнопку выключенной.
 */
export function useSingleFlight<A extends unknown[]>(
  fn: (...args: A) => Promise<void>,
): { busy: Ref<boolean>; run: (...args: A) => Promise<void> } {
  const busy = ref(false);
  async function run(...args: A): Promise<void> {
    if (busy.value) return;
    busy.value = true;
    try {
      await fn(...args);
    } finally {
      busy.value = false;
    }
  }
  return { busy, run };
}

/**
 * Ключ повтора для формы: один на открытие формы. Сервер по нему отдаёт
 * повторному запросу ту же запись (apps/api/src/idempotency.ts).
 */
export function newIdempotencyKey(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `form-${uuid}`;
}
