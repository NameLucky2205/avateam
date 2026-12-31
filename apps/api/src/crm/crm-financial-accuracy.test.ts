import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../records.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  getRecord: vi.fn(),
  getContactHistory: vi.fn(),
  workflowHome: vi.fn(),
  chat: vi.fn(),
  datesTimeZone: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../user-timezone.js', () => ({ datesTimeZone: mocks.datesTimeZone }));
vi.mock('../records.js', () => ({
  getRecord: mocks.getRecord,
  recordReadScopeSql: () => '',
}));
vi.mock('../permissions.js', () => ({
  fieldRuleCache: () => async () => new Map(),
  applyFieldViewRules: (_rules: unknown, data: unknown) => data ?? {},
}));
vi.mock('../contacts.js', () => ({
  getContactHistory: mocks.getContactHistory,
}));
vi.mock('../document-workflows/home.js', () => ({
  workflowHome: mocks.workflowHome,
}));
vi.mock('../ai/provider.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai/provider.js')>()),
  getAiProvider: () => ({ chat: mocks.chat }),
}));

import { companyOverview } from './company-overview.js';
import { clientSummary } from './client-summary.js';

const OWNER: Viewer = { userId: 1, role: 'owner', isStaff: true };

describe('CRM: точность расчётов companyOverview и clientSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.datesTimeZone.mockResolvedValue('UTC');
    mocks.getRecord.mockResolvedValue({ id: 50, title: 'ООО «Ромашка»', objectTypeKey: 'counterparty' });
    mocks.query.mockResolvedValue({ rows: [] });
    mocks.getContactHistory.mockResolvedValue({ items: [], actions: [] });
  });

  it('companyOverview накапливает долг в целых копейках и помечает truncated при >= 4000 счетах', async () => {
    const invoices: Array<{
      id: number; number: string; partyId: number; caseId: number | null; amount: number; paid: number;
      writtenOffAmount: number; currency: string; issuedAt: string; dueAt: string | null; ownerClosed: boolean;
    }> = [
      { id: 1, number: '1', partyId: 50, caseId: 10, amount: 0.1, paid: 0, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2026-01-10', dueAt: '2026-01-20', ownerClosed: false },
      { id: 2, number: '2', partyId: 50, caseId: 10, amount: 0.2, paid: 0, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2026-01-11', dueAt: '2026-01-21', ownerClosed: false },
      { id: 3, number: '3', partyId: 50, caseId: null, amount: 100.1, paid: 0, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2020-05-01', dueAt: null, ownerClosed: false },
      { id: 4, number: '4', partyId: 50, caseId: null, amount: 200.2, paid: 0, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2020-05-02', dueAt: null, ownerClosed: false },
    ];
    // Доводим длину home.invoices до 4000 счетами других контрагентов
    for (let i = 5; i <= 4000; i++) {
      invoices.push({
        id: i, number: String(i), partyId: 999, caseId: 99, amount: 10, paid: 0, writtenOffAmount: 0,
        currency: 'RUB', issuedAt: '2026-01-01', dueAt: null, ownerClosed: false,
      });
    }
    mocks.workflowHome.mockResolvedValueOnce({
      cases: [],
      invoices,
      parties: [],
      stages: { deal: [], contract: [] },
      truncated: { deal: 0, contract: 0 },
      limit: 2500,
    });

    const overview = await companyOverview(50, OWNER);
    expect(overview.debt).toEqual([
      { currency: 'RUB', amount: 0.3, unknown: 0, reconcile: 300.3 },
    ]);
    expect(overview.truncated).toBe(true);
  });

  it('clientSummary использует remainingReceivable, пропускает legacy 1С / остаток < 0.5 и форматирует по ru-RU', async () => {
    mocks.workflowHome.mockResolvedValueOnce({
      cases: [],
      invoices: [
        // Legacy 1С (до 2023 без сделки) → пропустить
        { id: 1, number: 'OLD-1', partyId: 50, caseId: null, amount: 5000, paid: 0, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2021-06-01', dueAt: null, ownerClosed: false },
        // Копеечный хвост < 0.5 → пропустить
        { id: 2, number: 'PENNY-2', partyId: 50, caseId: 10, amount: 100.4, paid: 100, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2026-02-01', dueAt: null, ownerClosed: false },
        // Полностью списан через writtenOffAmount → пропустить
        { id: 3, number: 'WO-3', partyId: 50, caseId: 10, amount: 1000, paid: 200, writtenOffAmount: 800, currency: 'RUB', issuedAt: '2026-02-01', dueAt: null, ownerClosed: false },
        // Актуальный долг с дробными копейками (1234.56 - 234.16 = 1000.4)
        { id: 4, number: 'INV-4', partyId: 50, caseId: 10, amount: 1234.56, paid: 234.16, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2026-02-01', dueAt: '2026-02-15', ownerClosed: false },
      ],
      parties: [],
      stages: { deal: [], contract: [] },
      truncated: { deal: 0, contract: 0 },
      limit: 2500,
    });
    mocks.chat.mockResolvedValueOnce({ text: 'invalid-non-json' });

    const summary = await clientSummary(50, OWNER);
    const invoiceFacts = summary.facts.filter((f) => f.kind === 'invoice');
    expect(invoiceFacts).toHaveLength(1);
    expect(invoiceFacts[0]?.title).toBe('Счёт INV-4');
    expect(invoiceFacts[0]?.text).not.toContain('0000000');
    expect(invoiceFacts[0]?.text).toContain('1 000,4 RUB');
  });

  it('clientSummary передаёт модели даты событий и сроки сделок в часовом поясе пользователя (#555)', async () => {
    mocks.datesTimeZone.mockResolvedValueOnce('Asia/Yakutsk');
    // 27.12.2026 08:00 Asia/Yakutsk (UTC+9) = 26.12.2026 23:00 UTC.
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 77,
        title: 'Поставка серверов',
        objectTypeKey: 'deal',
        objectTypeId: 2,
        data: {},
        statusName: 'В работе',
        statusActive: true,
        dueAt: new Date('2026-12-26T23:00:00.000Z'),
        updatedAt: new Date('2026-12-26T23:00:00.000Z'),
      }],
    });
    mocks.getContactHistory.mockResolvedValueOnce({
      items: [],
      actions: [{
        kind: 'action',
        id: 11,
        recordId: 50,
        recordTitle: 'ООО «Ромашка»',
        type: 'call',
        text: 'Согласовали отгрузку',
        channel: 'phone',
        direction: 'in',
        createdAt: '2026-12-26T23:00:00.000Z',
      }],
    });
    mocks.workflowHome.mockResolvedValueOnce({
      cases: [],
      invoices: [],
      parties: [],
      stages: { deal: [], contract: [] },
      truncated: { deal: 0, contract: 0 },
      limit: 2500,
    });
    mocks.chat.mockResolvedValueOnce({ text: 'invalid-non-json' });

    const summary = await clientSummary(50, OWNER);
    const dealFact = summary.facts.find((f) => f.kind === 'record');
    expect(dealFact?.text).toContain('срок 2026-12-27');

    const userPrompt = String(mocks.chat.mock.calls[0]?.[0]?.messages?.[1]?.content ?? '');
    expect(userPrompt).toContain('звонок · говорит: клиент · 2026-12-27 · ООО «Ромашка» — Согласовали отгрузку');
    expect(userPrompt).toContain('запись · 2026-12-27 · Поставка серверов — В работе, срок 2026-12-27');
    expect(userPrompt).not.toContain('2026-12-26');
  });

  it('companyOverview и clientSummary сохраняют календарные даты YYYY-MM-DD без сдвига в отрицательных поясах (#555)', async () => {
    mocks.datesTimeZone.mockResolvedValueOnce('America/New_York');
    mocks.query.mockResolvedValueOnce({
      rows: [{
        id: 78,
        title: 'Сделка с календарным сроком',
        objectTypeKey: 'deal',
        objectTypeId: 2,
        data: {},
        statusName: 'Новая',
        statusActive: true,
        dueAt: '2026-12-27',
        updatedAt: new Date('2026-12-27T15:00:00.000Z'),
      }],
    });
    mocks.workflowHome.mockResolvedValueOnce({
      cases: [],
      invoices: [
        { id: 10, number: 'INV-NY', partyId: 50, caseId: 78, amount: 500, paid: 0, writtenOffAmount: 0, currency: 'RUB', issuedAt: '2026-12-27', dueAt: '2026-12-30', ownerClosed: false },
      ],
      parties: [],
      stages: { deal: [], contract: [] },
      truncated: { deal: 0, contract: 0 },
      limit: 2500,
    });
    mocks.chat.mockResolvedValueOnce({ text: 'invalid-non-json' });

    const summary = await clientSummary(50, OWNER);
    const dealFact = summary.facts.find((f) => f.kind === 'record');
    const invoiceFact = summary.facts.find((f) => f.kind === 'invoice');
    expect(dealFact?.text).toContain('срок 2026-12-27');
    expect(invoiceFact?.text).toContain('срок 2026-12-30');

    const userPrompt = String(mocks.chat.mock.calls[0]?.[0]?.messages?.[1]?.content ?? '');
    expect(userPrompt).toContain('счёт · 2026-12-27 · Счёт INV-NY — не оплачен: 500 RUB, срок 2026-12-30');
    expect(userPrompt).toContain('запись · 2026-12-27 · Сделка с календарным сроком — Новая, срок 2026-12-27');
  });
});
