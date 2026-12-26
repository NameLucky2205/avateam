import { describe, expect, it } from 'vitest';
import { BOARD_KINDS, boardKindOf } from './board-kind';

describe('вид доски', () => {
  it('три вида с подсказкой: спринт, постоянная, вехи', () => {
    expect(BOARD_KINDS.map((k) => k.value)).toEqual(['sprint', 'standard', 'milestones']);
    expect(BOARD_KINDS.every((k) => k.hint.length > 0)).toBe(true);
  });

  it('вид из API: известный — как есть, неизвестный или пустой — постоянная доска', () => {
    expect(boardKindOf('milestones')).toBe('milestones');
    expect(boardKindOf('sprint')).toBe('sprint');
    expect(boardKindOf('roadmap')).toBe('standard');
    expect(boardKindOf(null)).toBe('standard');
  });
});
