import { describe, expect, it } from 'vitest';
import type { WorkflowHomeCase } from '@avateam/shared';
import { linkTargets, onecContractName, onecLinkNote } from './onec-links';

function homeCase(patch: Partial<WorkflowHomeCase>): WorkflowHomeCase {
  return { id: 1, kind: 'deal', title: 'Поставка', stage: null, stageName: null, stageColor: null, stageActive: true, partyId: 10, assignees: [],
    amount: null, amountFromField: false, currency: 'RUB', contractKind: null, invoiced: null, paid: null, unallocated: null, debt: null, invoiceCount: 0,
    plannedDueAt: null, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...patch };
}

describe('договор 1С: подписи', () => {
  it('номер и дата с годом; без номера — так и говорит', () => {
    expect(onecContractName({ number: 'В-42', issuedAt: '2019-02-25' })).toBe('Договор 1С № В-42 от 25.02.2019');
    expect(onecContractName({ number: '', issuedAt: null })).toBe('Договор 1С без номера');
  });

  it('кто и когда привязал вручную; автоматическую связь называет правилом', () => {
    expect(onecLinkNote({ link: 'manual', linkedBy: 'Анна Петрова', linkedAt: '2026-10-12T09:00:00Z' }))
      .toBe('привязано вручную · Анна Петрова · 12.10.2026');
    expect(onecLinkNote({ link: 'unlinked', linkedBy: null, linkedAt: '2026-10-12T09:00:00Z' })).toBe('отвязано вручную · 12.10.2026');
    expect(onecLinkNote({ link: 'auto', linkedBy: null, linkedAt: null })).toBe('связано автоматически: совпали номер и ИНН');
    expect(onecLinkNote({ link: 'none', linkedBy: null, linkedAt: null })).toBe('карточки в ERP нет');
  });
});

describe('договор 1С: к чему привязать', () => {
  it('только сделки и договоры того же клиента; сначала сделки, свежие выше', () => {
    const cases = [
      homeCase({ id: 1, kind: 'contract', title: 'Договор 5', updatedAt: '2026-10-05T00:00:00Z' }),
      homeCase({ id: 2, title: 'Старая сделка', updatedAt: '2026-01-01T00:00:00Z' }),
      homeCase({ id: 3, title: 'Новая сделка', updatedAt: '2026-10-09T00:00:00Z' }),
      homeCase({ id: 4, title: 'Чужая', partyId: 11 }),
    ];
    expect(linkTargets(cases, 10).map(item => item.label)).toEqual(['Сделка #3 · Новая сделка', 'Сделка #2 · Старая сделка', 'Договор #1 · Договор 5']);
    expect(linkTargets(cases, null)).toEqual([]);
  });
});
