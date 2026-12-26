import { describe, it, expect } from 'vitest';
import { collectReferences, mergeReferences } from '../src/ai/references.js';

/**
 * Записи, которых ассистент касался, — это ссылки, а не пересказ.
 *
 * «Нашёл задачу 60225: кружок «завершить» не работает» — и человек идёт искать
 * её руками, набирая номер в поиске. Ответ должен нести саму карточку: увидел —
 * открыл. Поэтому из результатов читающих инструментов вынимаем записи и
 * отдаём их рядом с текстом.
 */

describe('ссылки на записи из ответов инструментов', () => {
  it('берёт записи из страницы поиска', () => {
    const result = {
      data: [
        { id: 60225, title: 'Кружок «завершить» не работает', objectTypeKey: 'task', objectTypeName: 'Задача', statusName: 'На проверке' },
        { id: 58887, title: 'teamerp', objectTypeKey: 'project', objectTypeName: 'Проект', statusName: null },
      ],
      meta: { total: 2 },
    };

    expect(collectReferences('search_records', result)).toEqual([
      { id: 60225, title: 'Кружок «завершить» не работает', objectTypeKey: 'task', statusName: 'На проверке' },
      { id: 58887, title: 'teamerp', objectTypeKey: 'project', statusName: null },
    ]);
  });

  it('берёт одну запись из get_record', () => {
    const result = { id: 60225, title: 'Кружок «завершить» не работает', objectTypeKey: 'task', statusName: 'На проверке' };

    expect(collectReferences('get_record', result)).toEqual([
      { id: 60225, title: 'Кружок «завершить» не работает', objectTypeKey: 'task', statusName: 'На проверке' },
    ]);
  });

  it('берёт записи из голого массива — так отвечает list_records', () => {
    const result = [{ id: 7, title: 'Договор №5', objectTypeKey: 'contract', statusName: 'Подписан' }];

    expect(collectReferences('list_records', result)).toHaveLength(1);
  });

  /*
   * Ответы инструментов, в которых записей нет (список типов, пользователи,
   * ошибка), не должны порождать ссылок в никуда.
   */
  it('не выдумывает ссылки там, где записей нет', () => {
    expect(collectReferences('list_object_types', [{ key: 'task', name: 'Задача' }])).toEqual([]);
    expect(collectReferences('list_users', [{ id: 1, login: 'admin', name: 'Админ' }])).toEqual([]);
    expect(collectReferences('search_records', { error: 'нет прав' })).toEqual([]);
    expect(collectReferences('search_records', null)).toEqual([]);
  });

  it('запись без заголовка ссылкой не становится — по ней нечего узнать', () => {
    expect(collectReferences('get_record', { id: 5, title: '   ' })).toEqual([]);
  });
});

describe('накопление ссылок за разговор', () => {
  /*
   * Один вопрос может пройти через несколько инструментов (нашёл — открыл), и
   * та же запись придёт дважды. В ответе она должна быть одна.
   */
  it('одна и та же запись не повторяется', () => {
    const fromSearch = collectReferences('search_records', {
      data: [{ id: 1, title: 'Задача', objectTypeKey: 'task', statusName: 'Новая' }],
    });
    const fromGet = collectReferences('get_record', { id: 1, title: 'Задача', objectTypeKey: 'task', statusName: 'Новая' });

    expect(mergeReferences([...fromSearch, ...fromGet])).toHaveLength(1);
  });

  it('ссылок не больше десятка — иначе это уже не подсказка, а список', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1, title: `Запись ${i + 1}`, objectTypeKey: 'task', statusName: null,
    }));
    expect(mergeReferences(many).length).toBeLessThanOrEqual(10);
  });
});
