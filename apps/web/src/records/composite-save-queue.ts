// Очередь последовательного сохранения подполей составного поля (#670).
//
// Сервер при PATCH объединяет только верхний уровень record.data и заменяет
// значение составного поля (ФИО, адрес, телефон, email, сумма/валюта) целиком.
// Без очереди и локального черновика быстрый ввод двух подполей подряд
// (например, «Имя» → Tab → «Фамилия») отправляет два параллельных запроса из
// исходного record.data, и второй затирает первое подполе.

export interface CompositeSaveQueueOptions<TResult> {
  /** Сохранить полный объект составного поля на сервер. */
  save: (recordId: number, fieldKey: string, value: Record<string, unknown>) => Promise<TResult>;
  /** Вызывается после завершения всех накопленных правок этой пары (recordId, fieldKey). */
  onSettled?: (recordId: number, fieldKey: string, result: TResult) => void;
  /** Вызывается при ошибке последней попытки, когда новых правок в очереди нет. */
  onError?: (recordId: number, fieldKey: string, error: unknown) => void;
  /** Уведомление об обновлении/сбросе локального черновика (для UI). */
  onDraftChange?: (draftKey: string, draft: Record<string, unknown> | null) => void;
}

export interface CompositeSaveQueue {
  /** Добавить правку подполя (иммутабельно сливается с активным черновиком) и поставить сохранение в очередь. */
  enqueue(
    recordId: number,
    fieldKey: string,
    baseValue: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<void>;
  /** Текущий локальный черновик для пары (recordId, fieldKey), если сохранение ещё идёт. */
  draftOf(recordId: number, fieldKey: string): Record<string, unknown> | null;
}

interface QueueEntry {
  latest: Record<string, unknown>;
  dirty: boolean;
  done: Promise<void>;
}

export function compositeDraftKey(recordId: number, fieldKey: string): string {
  return `${recordId}:${fieldKey}`;
}

export function createCompositeSaveQueue<TResult>(
  options: CompositeSaveQueueOptions<TResult>,
): CompositeSaveQueue {
  const entries = new Map<string, QueueEntry>();

  const draftOf = (recordId: number, fieldKey: string): Record<string, unknown> | null => {
    const entry = entries.get(compositeDraftKey(recordId, fieldKey));
    return entry ? { ...entry.latest } : null;
  };

  const enqueue = (
    recordId: number,
    fieldKey: string,
    baseValue: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<void> => {
    const key = compositeDraftKey(recordId, fieldKey);
    const existing = entries.get(key);
    if (existing) {
      const merged = { ...existing.latest, ...patch };
      existing.latest = merged;
      existing.dirty = true;
      options.onDraftChange?.(key, { ...merged });
      return existing.done;
    }

    const initial = { ...baseValue, ...patch };
    const entry: QueueEntry = {
      latest: initial,
      dirty: true,
      done: Promise.resolve(),
    };
    entries.set(key, entry);
    options.onDraftChange?.(key, { ...initial });

    entry.done = (async () => {
      let lastSuccess: { value: TResult } | null = null;
      let lastOutcome: { ok: true; value: TResult } | { ok: false; error: unknown } | null = null;
      while (entry.dirty) {
        const snapshot = { ...entry.latest };
        entry.dirty = false;
        try {
          const result = await options.save(recordId, fieldKey, snapshot);
          lastSuccess = { value: result };
          lastOutcome = { ok: true, value: result };
        } catch (error) {
          lastOutcome = { ok: false, error };
        }
      }
      entries.delete(key);
      options.onDraftChange?.(key, null);
      if (lastSuccess) {
        options.onSettled?.(recordId, fieldKey, lastSuccess.value);
      }
      if (lastOutcome && !lastOutcome.ok) {
        options.onError?.(recordId, fieldKey, lastOutcome.error);
      }
    })();

    return entry.done;
  };

  return { enqueue, draftOf };
}
