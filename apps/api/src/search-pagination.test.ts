import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { searchPaginationSchema, searchRecords } from './search.js';
import type { Viewer } from './records.js';

const viewer: Viewer = { userId: 0, role: 'owner', isStaff: true };

describe('пагинация глобального поиска (#60311)', () => {
  it('HTTP-строки преобразуются, умолчания сохраняются, limit ограничен 100', () => {
    expect(searchPaginationSchema.parse({})).toEqual({ page: 1, limit: 30 });
    expect(searchPaginationSchema.parse({ page: '2', limit: '10' })).toEqual({ page: 2, limit: 10 });
    expect(searchPaginationSchema.parse({ page: 1, limit: 200 })).toEqual({ page: 1, limit: 100 });
  });

  it.each(['page', 'limit'] as const)('%s: нечисловой и некорректный HTTP-ввод отклоняется с именем поля', key => {
    for (const value of ['abc', 'NaN', 'Infinity', '', '0', '-1', '1.5', '9007199254740992', ['1', '2'], { value: '1' }]) {
      const parsed = searchPaginationSchema.safeParse({ [key]: value });
      expect(parsed.success, String(value)).toBe(false);
      if (!parsed.success) expect(parsed.error.issues[0]!.path).toEqual([key]);
    }
  });

  it.each(['page', 'limit'] as const)('%s: прямой вызов тоже валидируется до SQL, даже при пустом запросе', async key => {
    for (const value of [NaN, Infinity, -Infinity, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      for (const query of ['test', '']) {
        await expect(searchRecords(query, viewer, { [key]: value })).rejects.toBeInstanceOf(ZodError);
      }
    }
  });

  it('page не допускает переполнения точного целого OFFSET', () => {
    const max = Math.floor(Number.MAX_SAFE_INTEGER / 100);
    expect(searchPaginationSchema.parse({ page: max, limit: 100 }).page).toBe(max);
    expect(searchPaginationSchema.safeParse({ page: max + 1, limit: 100 }).success).toBe(false);
  });

  it('пустой запрос с корректной пагинацией возвращает нормальную пустую страницу', async () => {
    await expect(searchRecords('', viewer, { page: 2, limit: 200 })).resolves.toEqual({
      data: [], meta: { total: 0, page: 2, limit: 100 },
    });
  });
});
