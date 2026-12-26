import { describe, expect, it, vi } from 'vitest';
import { WORKFLOW_TEMPLATE_FIELDS, type WorkflowTerms } from '@avateam/shared';

// Шаблон собирается без базы: модули с подключениями подменены пустышками.
vi.mock('../db.js', () => ({ pool: { query: vi.fn() }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ getRecord: vi.fn(), isRecordAuditor: vi.fn(), recordReadScopeSql: vi.fn(), setStatusInTransaction: vi.fn() }));
vi.mock('../permissions.js', () => ({ can: vi.fn(), fieldRuleCache: vi.fn() }));
vi.mock('../files/storage.js', () => ({ putFile: vi.fn() }));
import { renderWorkflowTemplate, templateContext, type TemplateSource } from './word.js';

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
