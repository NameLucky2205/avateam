import { describe, expect, it, vi } from 'vitest';

vi.mock('../db.js', () => ({ pool: { query: vi.fn() } }));
vi.mock('../records.js', () => ({ recordReadScopeSql: vi.fn(() => '') }));
vi.mock('../email/contact-address.js', () => ({ contactEmailMatchSql: vi.fn(() => '') }));

const { counterpartyRefPlace } = await import('../contacts.js');

// GitLab #104: контакт с «Работает у» попадал в группу «Сделки».
describe('«Структура» контрагента: куда встаёт запись, у которой он контрагент', () => {
  it('сделка — в «Сделки»', () => {
    expect(counterpartyRefPlace('deal')).toEqual({ kind: 'deal', edge: 'counterparty' });
  });
  it('контакт — в связанные, подпись «работает у»', () => {
    expect(counterpartyRefPlace('contact')).toEqual({ kind: 'linked', edge: 'works_at' });
  });
  it('договор и обращение — в связанные, не в «Сделки»', () => {
    expect(counterpartyRefPlace('contract').kind).toBe('linked');
    expect(counterpartyRefPlace('ticket').kind).toBe('linked');
  });
});
