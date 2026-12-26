import { describe, test, expect } from 'vitest';
import { describeChecklistChange } from './checklist-diff';

const item = (text: string, done = false) => ({ text, done });

describe('describeChecklistChange (жучок №178)', () => {
  test('добавлен пункт', () => {
    expect(describeChecklistChange([item('А')], [item('А'), item('Б')])).toEqual(['добавлен пункт «Б»']);
  });

  test('первый пункт в пустом чек-листе', () => {
    expect(describeChecklistChange(null, [item('А')])).toEqual(['добавлен пункт «А»']);
  });

  test('отмечен и снята отметка', () => {
    expect(describeChecklistChange([item('А'), item('Б', true)], [item('А', true), item('Б')]))
      .toEqual(['отмечен пункт «А»', 'снята отметка с пункта «Б»']);
  });

  test('удалён пункт', () => {
    expect(describeChecklistChange([item('А'), item('Б'), item('В')], [item('А'), item('В')]))
      .toEqual(['удалён пункт «Б»']);
  });

  test('исправленный текст — правка, а не удаление с добавлением (№179)', () => {
    expect(describeChecklistChange([item('Пзвонить'), item('Б')], [item('Позвонить'), item('Б')]))
      .toEqual(['исправлен пункт «Пзвонить» → «Позвонить»']);
  });

  test('одинаковые пункты не путаются', () => {
    expect(describeChecklistChange([item('А'), item('А')], [item('А'), item('А', true)]))
      .toEqual(['отмечен пункт «А»']);
  });

  test('перестановка без других изменений', () => {
    expect(describeChecklistChange([item('А'), item('Б')], [item('Б'), item('А')]))
      .toEqual(['изменён порядок пунктов']);
  });

  test('мусор вместо массива не роняет историю', () => {
    expect(describeChecklistChange('строка', 42)).toEqual([]);
  });
});
