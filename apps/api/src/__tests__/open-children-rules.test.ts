// Жучок №226: родитель закрывался при открытой подзадаче без вопросов. Сервер
// отказывает (409 open_children) без согласия — здесь его чистые правила.
import { describe, expect, it } from 'vitest';
import { closesRecord, finalStatusKey, openChildrenMessage } from '../open-children-rules.js';

describe('закрывает ли переход запись', () => {
  it('из рабочего в завершающий — да', () => {
    expect(closesRecord(true, false)).toBe(true);
    expect(closesRecord(null, false)).toBe(true);
  });
  it('между завершающими, в рабочий и в неизвестный — нет', () => {
    expect(closesRecord(false, false)).toBe(false);
    expect(closesRecord(true, true)).toBe(false);
    expect(closesRecord(true, null)).toBe(false);
  });
});

describe('текст отказа', () => {
  const child = (id: number, title: string | null, visible = true) => ({ id, title, visible });

  it('называет первые три подзадачи и остаток', () => {
    const text = openChildrenMessage([child(1, 'А'), child(2, 'Б'), child(3, null), child(4, 'Г')]);
    expect(text).toBe('У задачи 4 подзадачи не завершены («А», «Б», «#3» и ещё 1). Закройте их вместе с задачей или отмените закрытие.');
  });

  it('одна подзадача — своим словом', () => {
    expect(openChildrenMessage([child(5, 'Отчёт')])).toContain('1 подзадача не завершена («Отчёт»)');
  });

  it('невидимую подзадачу по имени не называет', () => {
    const text = openChildrenMessage([child(1, 'Тайна', false), child(2, 'Явная')]);
    expect(text).not.toContain('Тайна');
    expect(text).toContain('«Явная» и ещё 1');
  });
});

describe('завершающий статус подзадачи другого типа', () => {
  it('«Выполнена», если есть, иначе первый завершающий', () => {
    expect(finalStatusKey([{ key: 'new', active: true }, { key: 'cancelled', active: false }, { key: 'done', active: false }])).toBe('done');
    expect(finalStatusKey([{ key: 'new', active: true }, { key: 'closed', active: false }])).toBe('closed');
    expect(finalStatusKey([{ key: 'new', active: true }])).toBeNull();
  });
});
