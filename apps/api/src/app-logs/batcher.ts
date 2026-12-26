// Очередь записей журнала с отправкой пачками.
//
// Главное требование: журнал не тормозит и не роняет приложение. Поэтому:
// - push() синхронный и дешёвый — только кладёт в массив;
// - очередь ограничена: при недоступной базе копим до queueMax, лишнее
//   отбрасываем и говорим об этом ОДИН раз за перебой, а не на каждую запись;
// - пишет одна пачка за раз, следующая — по таймеру или как набралась;
// - после ошибки ждём с нарастающей паузой, а не долбим базу каждые полсекунды;
// - ошибка данных (битая строка, нет таблицы) пачку не возвращает в очередь:
//   иначе одна «ядовитая» запись заблокировала бы журнал навсегда.
//
// Предупреждения идут через переданный warn — в stderr, мимо логгера. Если бы
// ошибка записи логов сама логировалась обычным путём, она попала бы в ту же
// очередь к той же недоступной базе.

export type BatchWriter<T> = (rows: readonly T[]) => Promise<void>;

export interface BatcherOptions<T> {
  write: BatchWriter<T>;
  warn: (message: string) => void;
  batchSize: number;
  flushIntervalMs: number;
  queueMax: number;
  /** Пауза после первой ошибки; дальше удваивается до retryMaxMs. */
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** Ошибка, после которой повтор бессмысленен (данные, схема). */
  isPermanentError?: (err: unknown) => boolean;
  now?: () => number;
}

export interface BatcherStats {
  queued: number;
  dropped: number;
  written: number;
  failing: boolean;
}

const DEFAULT_RETRY_BASE_MS = 2_000;
const DEFAULT_RETRY_MAX_MS = 60_000;

/** Класс SQLSTATE 22 (данные), 23 (ограничения), 42 (синтаксис, нет таблицы/прав). */
export function isPermanentPgError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^(22|23|42)/.test(code);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class LogBatcher<T> {
  private queue: T[] = [];
  private inFlight: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private retryAt = 0;
  private retryDelay: number;
  private failing = false;
  private overflowWarned = false;
  /** Об отклонённых пачках говорим один раз до первой удачной записи. */
  private rejectWarned = false;
  private droppedTotal = 0;
  private droppedSinceWarn = 0;
  private writtenTotal = 0;

  constructor(private readonly opts: BatcherOptions<T>) {
    this.retryDelay = opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Date.now();
  }

  /** Положить запись. Никогда не бросает и не ждёт сети. */
  push(row: T): void {
    if (this.queue.length >= this.opts.queueMax) {
      this.drop(1);
      return;
    }
    this.queue.push(row);
    if (this.queue.length >= this.opts.batchSize && !this.inFlight && this.now() >= this.retryAt) {
      void this.flush();
    }
  }

  private countDropped(count: number): void {
    this.droppedTotal += count;
    this.droppedSinceWarn += count;
  }

  /** Потеря из-за переполнения очереди: предупреждаем один раз за перебой. */
  private drop(count: number): void {
    this.countDropped(count);
    if (this.overflowWarned) return;
    this.overflowWarned = true;
    this.opts.warn(
      `журнал приложения: очередь записи в базу логов заполнена (${this.opts.queueMax}), `
      + 'новые записи в базу не попадут, пока она не освободится; в stdout пишется всё',
    );
  }

  /**
   * Отправить одну пачку. Если отправка уже идёт — вернуть её же промис.
   * Не бросает: ошибка записи становится предупреждением и паузой.
   */
  flush(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    if (this.queue.length === 0 || this.now() < this.retryAt) return Promise.resolve();
    const batch = this.queue.slice(0, this.opts.batchSize);
    this.queue = this.queue.slice(batch.length);
    this.inFlight = this.send(batch).finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private async send(batch: T[]): Promise<void> {
    try {
      await this.opts.write(batch);
      this.onSuccess(batch.length);
    } catch (err) {
      this.onFailure(batch, err);
    }
  }

  private onSuccess(count: number): void {
    this.writtenTotal += count;
    this.retryDelay = this.opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    if (this.failing || this.overflowWarned) {
      this.opts.warn(`журнал приложения: запись в базу логов восстановлена, потеряно записей: ${this.droppedSinceWarn}`);
    }
    this.failing = false;
    this.overflowWarned = false;
    this.rejectWarned = false;
    this.droppedSinceWarn = 0;
  }

  private onFailure(batch: T[], err: unknown): void {
    if (this.opts.isPermanentError?.(err)) {
      this.countDropped(batch.length);
      if (this.rejectWarned) return;
      this.rejectWarned = true;
      this.opts.warn(`журнал приложения: пачка из ${batch.length} записей отклонена базой логов и отброшена: ${errorText(err)}; `
        + 'следующие отклонённые пачки отбрасываются молча до первой удачной записи');
      return;
    }
    // Возвращаем пачку в голову очереди, сколько влезет; остальное — потеря.
    const room = Math.max(0, this.opts.queueMax - this.queue.length);
    const kept = batch.slice(0, room);
    this.queue = [...kept, ...this.queue];
    if (kept.length < batch.length) this.drop(batch.length - kept.length);

    this.retryAt = this.now() + this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, this.opts.retryMaxMs ?? DEFAULT_RETRY_MAX_MS);
    if (!this.failing) {
      this.failing = true;
      this.opts.warn(
        `журнал приложения: база логов недоступна (${errorText(err)}); `
        + `записи копятся в памяти до ${this.opts.queueMax}, в stdout пишется всё`,
      );
    }
  }

  /** Запустить сброс по таймеру. Таймер не держит процесс живым. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.flush(); }, this.opts.flushIntervalMs);
    this.timer.unref();
  }

  /**
   * Остановить таймер и дописать очередь, сколько успеем за timeoutMs.
   * Для остановки процесса: ждать недоступную базу дольше нельзя.
   */
  async close(timeoutMs: number): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.retryAt = 0;
    const deadline = this.now() + timeoutMs;
    const drain = async (): Promise<void> => {
      while ((this.queue.length > 0 || this.inFlight) && this.now() < deadline && !this.failing) {
        await this.flush();
      }
    };
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      drain(),
      new Promise<void>((resolve) => { timeout = setTimeout(resolve, timeoutMs); timeout.unref(); }),
    ]);
    if (timeout) clearTimeout(timeout);
  }

  stats(): BatcherStats {
    return {
      queued: this.queue.length,
      dropped: this.droppedTotal,
      written: this.writtenTotal,
      failing: this.failing,
    };
  }
}
