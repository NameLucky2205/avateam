import { describe, expect, it } from 'vitest';
import { nextFieldCell } from './field-permission-cell';

describe('права на поля: Просмотр и Ред. связаны (жучок №237)', () => {
  it('снятие «Просмотр» снимает «Ред.»', () => {
    expect(nextFieldCell({ canView: true, canEdit: true }, 'canView', false))
      .toEqual({ canView: false, canEdit: false });
  });

  it('включение «Ред.» включает «Просмотр»', () => {
    expect(nextFieldCell({ canView: false, canEdit: false }, 'canEdit', true))
      .toEqual({ canView: true, canEdit: true });
  });

  it('включение «Просмотр» не включает «Ред.» само', () => {
    expect(nextFieldCell({ canView: false, canEdit: false }, 'canView', true))
      .toEqual({ canView: true, canEdit: false });
  });

  it('снятие «Ред.» оставляет «Просмотр»', () => {
    expect(nextFieldCell({ canView: true, canEdit: true }, 'canEdit', false))
      .toEqual({ canView: true, canEdit: false });
  });

  it('исходная клетка не меняется, прочие свойства сохраняются', () => {
    const cell = { fieldKey: 'interest', role: 'member' as const, canView: true, canEdit: true };
    const next = nextFieldCell(cell, 'canView', false);
    expect(cell.canEdit).toBe(true);
    expect(next.fieldKey).toBe('interest');
  });
});
