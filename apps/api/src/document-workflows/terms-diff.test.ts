import { describe, expect, it } from 'vitest';
import type { WorkflowTerms } from '@avateam/shared';
import { changedTermKeys } from './terms-diff.js';

const BEFORE: WorkflowTerms = {
  revision: 3, amount: 12000, currency: 'RUB', contactId: 7, notes: 'звонить после обеда', paymentTerms: '',
  plannedDueAt: '2026-11-30', actualCompletedAt: null, updatedAt: '2026-10-19T15:00:00.000Z',
};

/** Ровно то, что шлёт окно «Условия и исполнение», когда человек ничего не менял. */
const UNCHANGED = {
  revision: 3, amount: 12000, currency: 'RUB', plannedDueAt: '2026-11-30', actualCompletedAt: null,
  contactId: 7, paymentTerms: '', notes: 'звонить после обеда',
};

describe('изменения условий дела (GitLab #125)', () => {
  it('окно прислало все поля без правок — изменений нет', () => {
    expect(changedTermKeys(BEFORE, UNCHANGED)).toEqual([]);
  });

  it('смена одного этапа — не изменение условий', () => {
    expect(changedTermKeys(BEFORE, { ...UNCHANGED, stage: 'signed', stageComment: 'подписали' })).toEqual([]);
  });

  it('правка только «Условий оплаты» — в списке только условия оплаты', () => {
    expect(changedTermKeys(BEFORE, { ...UNCHANGED, paymentTerms: 'предоплата 100 %' })).toEqual(['paymentTerms']);
  });

  it('сумма сравнивается числом, дата — днём, текст — без пробелов по краям', () => {
    expect(changedTermKeys({ ...BEFORE, amount: '12000.00' as unknown as number }, UNCHANGED)).toEqual([]);
    expect(changedTermKeys({ ...BEFORE, plannedDueAt: '2026-11-30T00:00:00.000Z' }, UNCHANGED)).toEqual([]);
    expect(changedTermKeys(BEFORE, { ...UNCHANGED, notes: ' звонить после обеда ' })).toEqual([]);
  });

  it('очистка суммы и контакта — изменения', () => {
    expect(changedTermKeys(BEFORE, { ...UNCHANGED, amount: null, contactId: null })).toEqual(['amount', 'contactId']);
  });

  it('не переданное поле не считается изменённым', () => {
    expect(changedTermKeys(BEFORE, { revision: 3, currency: 'USD' })).toEqual(['currency']);
  });
});
