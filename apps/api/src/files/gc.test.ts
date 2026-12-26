import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Уборка файлов смотрит ссылки во ВСЕХ аккаунтах.
 *
 * Было: dropUnreferenced проверял ссылки через pool — под RLS текущего
 * аккаунта, а хранилище общее: ключ — sha256 содержимого. Одинаковый файл у
 * двух аккаунтов — один блоб, и удаление у первого стирало файл второго.
 * Стало: факт ссылки читается через bypass (только ключи, данные не читаются).
 * Живой прогон со ссылкой из другого аккаунта — test/files-gc.test.ts.
 */
vi.mock('../db.js', () => ({ pool: { query: vi.fn() }, bypassQuery: vi.fn() }));
vi.mock('./storage.js', () => ({ removeFile: vi.fn(async () => true) }));

const { pool, bypassQuery } = await import('../db.js');
const { removeFile } = await import('./storage.js');
const { dropUnreferenced } = await import('./gc.js');

beforeEach(() => {
  vi.mocked(pool.query).mockReset().mockResolvedValue({ rows: [{ key: 'ab/cd/shared' }] } as never);
  vi.mocked(bypassQuery).mockReset();
  vi.mocked(removeFile).mockClear();
});

describe('уборка неиспользуемых файлов', () => {
  it('ссылки ищутся мимо RLS: файл, нужный другому аккаунту, остаётся', async () => {
    // Ссылка есть в другом аккаунте — bypass-запрос ключ не возвращает.
    vi.mocked(bypassQuery).mockResolvedValue({ rows: [] } as never);
    await expect(dropUnreferenced(['ab/cd/shared'])).resolves.toBe(0);
    expect(removeFile).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('из запроса возвращаются только ключи, и удаляется только то, на что ссылок нет нигде', async () => {
    vi.mocked(bypassQuery).mockResolvedValue({ rows: [{ key: 'ab/cd/orphan' }] } as never);
    await expect(dropUnreferenced(['ab/cd/orphan', 'ab/cd/shared', 'ab/cd/orphan', ''])).resolves.toBe(1);
    expect(vi.mocked(removeFile).mock.calls).toEqual([['ab/cd/orphan']]);
    const [sql, params] = vi.mocked(bypassQuery).mock.calls[0]!;
    expect(sql).toMatch(/^SELECT k AS key FROM unnest/);
    expect(sql).toContain('FROM record_attachment_versions r WHERE r.storage_key = k');
    expect(params).toEqual([['ab/cd/orphan', 'ab/cd/shared']]);
  });

  it('сбой проверки ничего не удаляет и не бросает наружу', async () => {
    vi.mocked(bypassQuery).mockRejectedValue(new Error('нет соединения'));
    await expect(dropUnreferenced(['ab/cd/x'])).resolves.toBe(0);
    expect(removeFile).not.toHaveBeenCalled();
  });
});
