import { describe, expect, it, vi } from 'vitest';

// Проход скачивания файлов без базы: захват строк — заглушка, которую тест
// отпускает сам, когда нужно.
const { bypassQuery } = vi.hoisted(() => ({ bypassQuery: vi.fn() }));
vi.mock('../../db.js', () => ({
  bypassQuery,
  pool: { query: vi.fn() },
  runWithAccount: (_acc: number, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('../../files/storage.js', () => ({ putFile: vi.fn() }));

const { channelFilesTick } = await import('./files.js');

describe('channelFilesTick — проход не запускается поверх идущего', () => {
  it('пока первый проход ждёт, второй сразу выходит и строк не захватывает', async () => {
    let release: (v: { rows: unknown[] }) => void = () => undefined;
    bypassQuery.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));

    const first = channelFilesTick();
    expect(await channelFilesTick()).toBe(0);
    expect(bypassQuery).toHaveBeenCalledTimes(1);

    release({ rows: [] });
    expect(await first).toBe(0);

    bypassQuery.mockResolvedValueOnce({ rows: [] });
    await channelFilesTick();
    expect(bypassQuery).toHaveBeenCalledTimes(2);
  });

  it('захват — одним UPDATE с арендой и SKIP LOCKED: второй процесс тех же строк не увидит', async () => {
    bypassQuery.mockResolvedValueOnce({ rows: [] });
    await channelFilesTick();
    const sql = String(bypassQuery.mock.calls.at(-1)?.[0]);
    expect(sql).toMatch(/UPDATE channel_file_queue/);
    expect(sql).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(sql).toMatch(/next_try_at = now\(\) \+ make_interval/);
  });
});
