import { describe, it, expect } from 'vitest';
import { mergeBlocks, pagePatchSchema } from '../dev/wiki.js';

// Точечная правка статьи вики: редактор страницы автосохраняет только текст,
// кнопки блоков досок — только доски. Ни одно из них не должно затирать другое.
const TEXT = { type: 'text' as const, html: '<p>старый</p>' };
const TEXT2 = { type: 'text' as const, html: '<p>второй</p>' };
const BOARD = { type: 'board' as const, boardId: 7, view: 'summary' as const };

describe('mergeBlocks', () => {
  it('новый текст заменяет все текстовые блоки одним, доски остаются', () => {
    const out = mergeBlocks([TEXT, BOARD, TEXT2], { html: '<p>новый</p>' });

    expect(out).toEqual([{ type: 'text', html: '<p>новый</p>' }, BOARD]);
  });

  it('новый набор досок не трогает текст', () => {
    const out = mergeBlocks([TEXT, BOARD], { boards: [{ boardId: 9, view: 'columns' }] });

    expect(out).toEqual([TEXT, { type: 'board', boardId: 9, view: 'columns' }]);
  });

  it('пустой набор досок убирает их все', () => {
    expect(mergeBlocks([TEXT, BOARD], { boards: [] })).toEqual([TEXT]);
  });
});

describe('pagePatchSchema', () => {
  it('пустая правка отклоняется', () => {
    expect(pagePatchSchema.safeParse({}).success).toBe(false);
  });

  it('один текст — достаточно', () => {
    expect(pagePatchSchema.safeParse({ html: '<p>x</p>' }).success).toBe(true);
  });

  it('вид блока доски — только из известных', () => {
    expect(pagePatchSchema.safeParse({ boards: [{ boardId: 1, view: 'tree' }] }).success).toBe(false);
  });
});
