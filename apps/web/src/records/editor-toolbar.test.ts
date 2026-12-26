import { describe, it, expect } from 'vitest';
import { TOOLBAR_GROUPS, TEXT_COLORS, HIGHLIGHT_COLORS } from './editor-toolbar';

/**
 * Состав панели. Проверяем не внешний вид, а целостность описания: повтор
 * действия означает две кнопки, делающие одно и то же, а цвет без значения —
 * кнопку, которая ничего не меняет.
 */
describe('панель инструментов', () => {
  const items = TOOLBAR_GROUPS.flat();

  it('действия не повторяются', () => {
    const seen = new Set(items.map((i) => i.action));
    expect(seen.size).toBe(items.length);
  });

  it('у каждой кнопки есть человеческое название', () => {
    for (const i of items) expect(i.title.length).toBeGreaterThan(2);
  });

  it('группы не пустые и их несколько', () => {
    expect(TOOLBAR_GROUPS.length).toBeGreaterThanOrEqual(5);
    for (const g of TOOLBAR_GROUPS) expect(g.length).toBeGreaterThan(0);
  });

  it('есть основные действия редактирования', () => {
    const actions = new Set(items.map((i) => i.action));
    for (const a of ['undo', 'bold', 'bulletList', 'taskList', 'table', 'link'] as const) {
      expect(actions.has(a), a).toBe(true);
    }
  });
});

describe('цвета', () => {
  it('первый пункт снимает цвет — иначе выбранный цвет не отменить', () => {
    expect(TEXT_COLORS[0]?.value).toBe('');
    expect(HIGHLIGHT_COLORS[0]?.value).toBe('');
  });

  it('остальные цвета заданы шестнадцатеричным кодом', () => {
    for (const c of [...TEXT_COLORS, ...HIGHLIGHT_COLORS].slice(1)) {
      if (!c.value) continue;
      expect(c.value).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
