import { describe, expect, it } from 'vitest';
import { boardHistoryText, isBoardHistoryKind } from '../record-history-board.js';

// GitLab #105: переносы по доске были в ленте базы, но «История» (и лента
// карточки задачи, собранная из неё) их не показывала.
const names = {
  boards: new Map([[7, 'Тест доска']]),
  columns: new Map([[71, 'В работе']]),
};

describe('переносы карточки в «Истории»', () => {
  it('перенос называет доску и колонку', () => {
    expect(boardHistoryText('column_move', { boardId: 7, columnId: 71 }, names))
      .toBe('перенёс карточку: «Тест доска» › «В работе»');
  });

  it('удалённые доска и колонка не роняют строку', () => {
    expect(boardHistoryText('column_move', { boardId: 8, columnId: 99 }, names))
      .toBe('перенёс карточку: доска удалена › колонка удалена');
  });

  it('снятие с доски', () => {
    expect(boardHistoryText('board_remove', { boardId: 7 }, names)).toBe('убрал карточку с доски «Тест доска»');
  });

  it('id строкой из старых payload тоже понимается', () => {
    expect(boardHistoryText('column_move', { boardId: '7', columnId: '71' }, names))
      .toBe('перенёс карточку: «Тест доска» › «В работе»');
  });

  it('другие системные действия — не переносы', () => {
    expect(isBoardHistoryKind('column_move')).toBe(true);
    expect(isBoardHistoryKind('board_remove')).toBe(true);
    expect(isBoardHistoryKind('assignee')).toBe(false);
  });
});
