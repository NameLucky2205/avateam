import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKFLOW_TEMPLATE_FIELDS, type WorkflowTerms } from '@avateam/shared';

// Шаблон собирается без базы: модули с подключениями подменены пустышками.
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  getRecord: vi.fn(),
  putFile: vi.fn(),
  caseDetail: vi.fn(),
  getTerms: vi.fn(),
  requireCase: vi.fn(),
}));
vi.mock('../db.js', () => ({ pool: { query: mocks.query }, tx: mocks.tx, currentAccountId: () => 1 }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ getRecord: mocks.getRecord, isRecordAuditor: async () => false, recordReadScopeSql: vi.fn(), setStatusInTransaction: vi.fn() }));
vi.mock('../permissions.js', () => ({ can: async () => true, fieldRuleCache: vi.fn() }));
vi.mock('../files/storage.js', () => ({ putFile: mocks.putFile }));
vi.mock('./model.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./model.js')>();
  return { ...actual, caseDetail: mocks.caseDetail, getTerms: mocks.getTerms, requireCase: mocks.requireCase };
});
import { generateWord, renderWorkflowTemplate, templateContext, type TemplateSource } from './word.js';
import { generateDocumentSchema } from './routes.js';

const terms: WorkflowTerms = { revision: 1, amount: 120_000, currency: 'RUB', contactId: null, notes: '', paymentTerms: '50% предоплата',
  plannedDueAt: '2026-11-01', actualCompletedAt: null, updatedAt: null };
/** Реквизиты так, как их кладёт загрузка из 1С (onec-banks.ts). */
const BANK_FROM_1C = { bank_name: 'ПАО Банк', bank_bik: '044525000', bank_account: '40702810000000000001', bank_corr: '30101810000000000000' };

function source(patch: Partial<TemplateSource> = {}): TemplateSource {
  return { record: { id: 7, title: 'Поставка', data: {} }, workflow: terms,
    party: { title: 'ООО «Север»', data: { inn: '1234567890', kpp: '123401001', legal_address: 'г Москва', ...BANK_FROM_1C } },
    contact: null, ...patch };
}

describe('реквизиты клиента в шаблоне договора', () => {
  it('корр. счёт берётся из поля, которое заполняет 1С', () => {
    expect(renderWorkflowTemplate('К/с {{data.bank_corr_account}}', templateContext(source()))).toBe('К/с 30101810000000000000');
  });

  it('карточка, где корр. счёт записан под старым ключом, тоже подставляется', () => {
    const party = { title: 'ООО «Юг»', data: { bank_corr_account: '30101810000000000002' } };
    expect(renderWorkflowTemplate('К/с {{data.bank_corr_account}}', templateContext(source({ party })))).toBe('К/с 30101810000000000002');
  });

  it('пустой реквизит останавливает формирование и называет, что заполнить', () => {
    const party = { title: 'ООО «Юг»', data: {} };
    expect(() => renderWorkflowTemplate('К/с {{data.bank_corr_account}}', templateContext(source({ party }))))
      .toThrow('Заполните поля шаблона: data.bank_corr_account');
  });
});

describe('плейсхолдеры, которые обещает конструктор шаблонов', () => {
  it('генератор заполняет каждый, когда клиент, контакт и условия заполнены', () => {
    const context = templateContext(source({ contact: { title: 'Анна Петрова', data: { email: 'anna@example.com' } } }));
    expect(WORKFLOW_TEMPLATE_FIELDS.length).toBeGreaterThan(0);
    for (const field of WORKFLOW_TEMPLATE_FIELDS) {
      expect(() => renderWorkflowTemplate(`{{${field.key}}}`, context), field.key).not.toThrow();
    }
  });
});

describe('сумма в шаблоне договора', () => {
  it('без суммы в условиях берётся поле «Сумма» карточки — тот же план, что в окне сделки', () => {
    const context = templateContext(source({ workflow: { ...terms, amount: null }, record: { id: 7, title: 'Поставка', data: { amount: 90_000 } } }));
    expect(renderWorkflowTemplate('{{data.amount}} {{data.currency}}', context)).toBe('90000 RUB');
  });

  it('сумма из условий главнее поля карточки', () => {
    const context = templateContext(source({ record: { id: 7, title: 'Поставка', data: { amount: 90_000 } } }));
    expect(renderWorkflowTemplate('{{data.amount}}', context)).toBe('120000');
  });
});

describe('#720 · формирование Word при «Контакт в документе = Не выбран» (contactId: null)', () => {
  const viewer = { userId: 7, role: 'admin' as const, isStaff: true };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireCase.mockResolvedValue({ id: 7, objectTypeKey: 'deal', title: 'Поставка', counterpartyId: 3, updatedAt: '2026-10-01T00:00:00Z', data: {} });
    mocks.getTerms.mockResolvedValue({ ...terms, contactId: null });
    mocks.getRecord.mockImplementation(async (id: number) => {
      if (id === 3) return { id: 3, objectTypeKey: 'counterparty', title: 'ООО «Север»', data: {}, updatedAt: '2026-10-01T00:00:00Z' };
      if (id === 15) return { id: 15, objectTypeKey: 'contact', title: 'Анна', counterpartyId: 3, data: { email: 'anna@example.com' }, updatedAt: '2026-10-01T00:00:00Z' };
      return null;
    });
    mocks.putFile.mockResolvedValue({ size: 128, storageKey: 'k', sha256: 'h' });
    mocks.query.mockResolvedValue({ rows: [{ id: 1, name: 'Письмо', body: 'Документ {{title}}', format: 'text', updated_at: '2026-10-01T00:00:00Z', type_key: 'deal' }] });
    mocks.tx.mockImplementation(async (fn: (c: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) =>
      fn({
        query: async (sql: string) => {
          if (sql.includes('FROM records WHERE')) return { rows: [{ id: 7, updated_at: '2026-10-01T00:00:00Z' }, { id: 3, updated_at: '2026-10-01T00:00:00Z' }, { id: 15, updated_at: '2026-10-01T00:00:00Z' }] };
          if (sql.includes('FROM document_workflow_cases')) return { rows: [{ revision: 1 }] };
          if (sql.includes('INSERT INTO record_attachments')) return { rows: [{ id: 101 }] };
          if (sql.includes('INSERT INTO documents')) return { rows: [{ id: 201 }] };
          return { rows: [] };
        },
      }));
    mocks.caseDetail.mockResolvedValue({ record: { id: 7 } });
  });

  it('схема маршрута принимает contactId: null, undefined и положительное число, но отклоняет 0 и отрицательные', () => {
    expect(generateDocumentSchema.parse({ templateId: 1, contactId: null })).toEqual({ templateId: 1, contactId: null });
    expect(generateDocumentSchema.parse({ templateId: 1 })).toEqual({ templateId: 1 });
    expect(generateDocumentSchema.parse({ templateId: 1, contactId: 15 })).toEqual({ templateId: 1, contactId: 15 });
    expect(() => generateDocumentSchema.parse({ templateId: 1, contactId: 0 })).toThrow();
    expect(() => generateDocumentSchema.parse({ templateId: 1, contactId: -5 })).toThrow();
  });

  it('формирует документ без контакта при contactId: null, даже если в условиях сделки сохранён контакт', async () => {
    mocks.getTerms.mockResolvedValue({ ...terms, contactId: 999 });
    await expect(generateWord(7, 1, viewer, null)).resolves.toEqual({ record: { id: 7 } });
    // Явный null не обращается к устаревшему workflow.contactId (999).
    expect(mocks.getRecord).not.toHaveBeenCalledWith(999, viewer);
  });

  it('при contactId: undefined продолжает брать контакт из условий сделки', async () => {
    mocks.getTerms.mockResolvedValue({ ...terms, contactId: 15 });
    await expect(generateWord(7, 1, viewer, undefined)).resolves.toEqual({ record: { id: 7 } });
    expect(mocks.getRecord).toHaveBeenCalledWith(15, viewer);
  });
});
