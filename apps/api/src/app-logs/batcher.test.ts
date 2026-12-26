import { describe, it, expect, vi } from 'vitest';
import { LogBatcher, isPermanentPgError, type BatcherOptions } from './batcher.js';

// Очередь журнала: не тормозит и не роняет приложение, при недоступной базе
// роняет лишнее с одним предупреждением, а не с предупреждением на запись.
// Чистые тесты без базы: писатель подменён, время — ручное.

interface Harness {
  batcher: LogBatcher<number>;
  written: number[][];
  warnings: string[];
  clock: { t: number };
  fail: { error: unknown | null };
}

function harness(overrides: Partial<BatcherOptions<number>> = {}): Harness {
  const written: number[][] = [];
  const warnings: string[] = [];
  const clock = { t: 1_000 };
  const fail: { error: unknown | null } = { error: null };
  const batcher = new LogBatcher<number>({
    write: async (rows) => {
      if (fail.error) throw fail.error;
      written.push([...rows]);
    },
    warn: (m) => warnings.push(m),
    batchSize: 3,
    flushIntervalMs: 1000,
    queueMax: 5,
    retryBaseMs: 100,
    retryMaxMs: 400,
    isPermanentError: isPermanentPgError,
    now: () => clock.t,
    ...overrides,
  });
  return { batcher, written, warnings, clock, fail };
}

const connRefused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5544'), { code: 'ECONNREFUSED' });

describe('LogBatcher: пачки', () => {
  it('пишет пачками не больше batchSize, по порядку', async () => {
    // Arrange
    const h = harness({ queueMax: 100 });
    // Act
    [1, 2, 3, 4, 5].forEach((n) => h.batcher.push(n));
    await h.batcher.flush();
    await h.batcher.flush();
    // Assert
    expect(h.written).toEqual([[1, 2, 3], [4, 5]]);
    expect(h.batcher.stats()).toMatchObject({ queued: 0, written: 5, dropped: 0 });
  });

  it('набралась полная пачка — отправляет сам, не дожидаясь таймера', async () => {
    const h = harness();
    [1, 2, 3].forEach((n) => h.batcher.push(n));
    await Promise.resolve();
    await h.batcher.flush(); // дождаться уже начатой отправки
    expect(h.written).toEqual([[1, 2, 3]]);
  });

  it('пустая очередь — в базу не ходит', async () => {
    const write = vi.fn(async () => {});
    const h = harness({ write });
    await h.batcher.flush();
    expect(write).not.toHaveBeenCalled();
  });

  it('пока пачка в пути, вторую не начинает', async () => {
    // Arrange
    let release: () => void = () => {};
    const write = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const h = harness({ write, queueMax: 100 });
    [1, 2].forEach((n) => h.batcher.push(n));
    // Act
    const first = h.batcher.flush();
    const second = h.batcher.flush();
    release();
    await Promise.all([first, second]);
    // Assert
    expect(write).toHaveBeenCalledTimes(1);
  });
});

describe('LogBatcher: предел очереди', () => {
  it('сверх queueMax — отбрасывает и предупреждает один раз', () => {
    // Arrange
    const h = harness({ batchSize: 100, queueMax: 5 });
    // Act
    for (let n = 0; n < 50; n += 1) h.batcher.push(n);
    // Assert
    expect(h.batcher.stats()).toMatchObject({ queued: 5, dropped: 45 });
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toContain('очередь');
  });

  it('push не бросает, даже когда писатель падает синхронно', () => {
    const h = harness({ write: () => { throw new Error('sync boom'); } });
    expect(() => { for (let n = 0; n < 10; n += 1) h.batcher.push(n); }).not.toThrow();
  });
});

describe('LogBatcher: база логов недоступна', () => {
  it('пачка возвращается в очередь, одно предупреждение, пауза перед повтором', async () => {
    // Arrange
    const h = harness({ queueMax: 100 });
    h.fail.error = connRefused;
    [1, 2].forEach((n) => h.batcher.push(n));
    // Act
    await h.batcher.flush();
    await h.batcher.flush(); // ещё в паузе — в базу не идёт
    await h.batcher.flush();
    // Assert
    expect(h.batcher.stats()).toMatchObject({ queued: 2, failing: true, dropped: 0 });
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toContain('недоступна');
    expect(h.warnings[0]).toContain('ECONNREFUSED');
  });

  it('пауза растёт вдвое и упирается в предел', async () => {
    // Arrange
    const write = vi.fn(async () => { throw connRefused; });
    const h = harness({ write, queueMax: 100 });
    h.batcher.push(1);
    // Act + Assert: 100 → 200 → 400 → 400
    await h.batcher.flush();
    for (const pause of [100, 200, 400, 400]) {
      h.clock.t += pause - 1;
      await h.batcher.flush();
      const before = write.mock.calls.length;
      h.clock.t += 1;
      await h.batcher.flush();
      expect(write.mock.calls.length).toBe(before + 1);
    }
  });

  it('копит до предела, лишнее роняет; после восстановления дописывает и сообщает о потере', async () => {
    // Arrange
    const h = harness({ batchSize: 2, queueMax: 4 });
    h.fail.error = connRefused;
    [1, 2].forEach((n) => h.batcher.push(n));
    await h.batcher.flush(); // упала, 1 и 2 вернулись в очередь
    // Act: во время перебоя пришло ещё 5 записей — влезут две
    [3, 4, 5, 6, 7].forEach((n) => h.batcher.push(n));
    h.fail.error = null;
    h.clock.t += 10_000;
    await h.batcher.flush();
    await h.batcher.flush();
    // Assert
    expect(h.written.flat()).toEqual([1, 2, 3, 4]);
    expect(h.batcher.stats()).toMatchObject({ queued: 0, dropped: 3, failing: false });
    expect(h.warnings).toHaveLength(3); // недоступна, очередь полна, восстановлена
    expect(h.warnings[2]).toContain('восстановлена');
    expect(h.warnings[2]).toContain('3');
  });

  it('новый перебой после восстановления снова предупреждает — один раз', async () => {
    const h = harness({ queueMax: 100 });
    h.fail.error = connRefused;
    h.batcher.push(1);
    await h.batcher.flush();
    h.fail.error = null;
    h.clock.t += 1_000;
    await h.batcher.flush();
    h.fail.error = connRefused;
    h.batcher.push(2);
    await h.batcher.flush();
    expect(h.warnings.filter((w) => w.includes('недоступна'))).toHaveLength(2);
  });

  it('ошибка данных (SQLSTATE 22/23/42) — пачка отбрасывается, а не блокирует очередь', async () => {
    // Arrange
    const h = harness({ queueMax: 100 });
    h.fail.error = Object.assign(new Error('relation "app_logs" does not exist'), { code: '42P01' });
    [1, 2, 3, 4].forEach((n) => h.batcher.push(n));
    // Act
    await h.batcher.flush();
    // Assert
    expect(h.batcher.stats()).toMatchObject({ queued: 1, dropped: 3, failing: false });
    expect(h.warnings[0]).toContain('отклонена');
  });

  it('пачки отклоняются подряд — предупреждение одно, а не на каждую', async () => {
    const h = harness({ queueMax: 100 });
    h.fail.error = Object.assign(new Error('permission denied for table app_logs'), { code: '42501' });
    for (let round = 0; round < 5; round += 1) {
      [1, 2, 3].forEach((n) => h.batcher.push(n));
      await h.batcher.flush();
    }
    expect(h.batcher.stats().dropped).toBe(15);
    expect(h.warnings).toHaveLength(1);
  });
});

describe('LogBatcher: остановка', () => {
  it('close дописывает очередь', async () => {
    const h = harness({ queueMax: 100 });
    [1, 2, 3, 4, 5, 6, 7].forEach((n) => h.batcher.push(n));
    await h.batcher.close(1_000);
    expect(h.written.flat()).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('close при недоступной базе не висит', async () => {
    const h = harness({ queueMax: 100, now: Date.now });
    h.fail.error = connRefused;
    [1, 2].forEach((n) => h.batcher.push(n));
    const started = Date.now();
    await h.batcher.close(200);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe('isPermanentPgError', () => {
  it('отличает ошибки данных от сетевых', () => {
    expect(isPermanentPgError({ code: '22P05' })).toBe(true);
    expect(isPermanentPgError({ code: '42501' })).toBe(true);
    expect(isPermanentPgError({ code: '57P01' })).toBe(false);
    expect(isPermanentPgError(connRefused)).toBe(false);
    expect(isPermanentPgError(null)).toBe(false);
  });
});
