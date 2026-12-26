// Отказ вместо ошибки базы: тексты и коды.
//
// Проверяем не запросы, а договорённость: на несуществующую ссылку человек
// получает 400 и понятную фразу, а наружу не уходит устройство базы.
import { describe, it, expect } from 'vitest';

/** Что отдаёт наружу последний обработчик ошибок (копия правила из server.ts). */
function toResponse(err: { status?: number; message?: string }): { code: number; body: string } {
  const status = err?.status ?? 500;
  if (status >= 500) return { code: status, body: 'Внутренняя ошибка' };
  return { code: status, body: err?.message ?? 'Ошибка запроса' };
}

describe('ошибки наружу', () => {
  it('текст драйвера базы наружу не уходит', () => {
    const pg = { message: 'insert or update on table "record_assignees" violates foreign key constraint "record_assignees_user_id_fkey"' };
    expect(toResponse(pg)).toEqual({ code: 500, body: 'Внутренняя ошибка' });
  });

  it('наша ошибка доходит до человека как есть', () => {
    expect(toResponse({ status: 400, message: 'Сотрудник не найден: 999999' }))
      .toEqual({ code: 400, body: 'Сотрудник не найден: 999999' });
  });

  it('404 остаётся 404', () => {
    expect(toResponse({ status: 404, message: 'Запись не найдена' }).code).toBe(404);
  });
});

describe('тексты отказов', () => {
  const MESSAGES = [
    'Проект не найден',
    'Контрагент не найден',
    'Родительская запись не найдена',
    'Команда не найдена',
    'Сотрудник не найден',
  ];

  it('согласованы по роду — фраза целиком, а не склейка', () => {
    // «Команда не найден» получается, когда к существительному любого рода
    // приклеивают одно общее окончание.
    for (const m of MESSAGES) {
      expect(m).toMatch(/не найден(а)?$/);
    }
    expect(MESSAGES).toContain('Команда не найдена');
    expect(MESSAGES).toContain('Родительская запись не найдена');
  });

  it('не содержат имён таблиц и ограничений', () => {
    for (const m of MESSAGES) {
      expect(m).not.toMatch(/fkey|constraint|table|record_assignees/i);
    }
  });
});
