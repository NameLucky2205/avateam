import { describe, expect, it } from 'vitest';
import { createPiiSession, isValidLuhn } from './pii-redactor.js';

describe('Сессионный маскировщик ПДн (152-ФЗ, pii-redactor)', () => {
  it('детерминированно маскирует email в пределах сессии и восстанавливает обратно', () => {
    const pii = createPiiSession();
    const t1 = pii.redactText('Клиент: ivan.petrov@example.com, копия: maria@corp.co.ru.');
    const t2 = pii.redactText('Повторный контакт ivan.petrov@example.com и mailto:maria@corp.co.ru');

    expect(t1).toBe('Клиент: [EMAIL_1], копия: [EMAIL_2].');
    expect(t2).toBe('Повторный контакт [EMAIL_1] и mailto:[EMAIL_2]');
    expect(pii.restoreText('Напишите [EMAIL_1] и [EMAIL_2].')).toBe(
      'Напишите ivan.petrov@example.com и maria@corp.co.ru.',
    );
    expect(pii.stats()).toEqual({
      totalRedacted: 4,
      uniqueValues: 2,
      byType: { EMAIL: 4 },
    });
  });

  it('маскирует российские и международные форматы телефонов', () => {
    const pii = createPiiSession();
    const src = [
      'Моб1: +7 (999) 123-45-67',
      'Моб2: 8 (999) 123-45-67',
      'Моб3: +79991234567',
      'Моб4: 89991234567',
      'США: +1 (555) 234-5678',
      'Британия: +44 20 7946 0958',
      'Германия: +49 30 901820',
    ].join('\n');

    const redacted = pii.redactText(src);
    expect(redacted).not.toContain('999');
    expect(redacted).not.toContain('234-5678');
    expect(redacted).not.toContain('7946');
    expect(redacted).not.toContain('901820');
    expect(redacted).toContain('[PHONE_1]');
    expect(redacted).toContain('[PHONE_7]');
    expect(pii.restoreText(redacted)).toBe(src);
    expect(pii.stats().byType.PHONE).toBe(7);
  });

  it('маскирует ИНН (10 и 12 цифр) по метке в тексте и по именам JSON-полей, сопоставляя значения', () => {
    const pii = createPiiSession();
    const text = 'ООО Ромашка, ИНН: 7707083893, ИП Сидоров inn=500100732259, заказ 7707083893 без метки';
    const redactedText = pii.redactText(text);

    expect(redactedText).toBe('ООО Ромашка, ИНН: [INN_1], ИП Сидоров inn=[INN_2], заказ 7707083893 без метки');

    const payload = {
      company: { inn: '7707083893', taxId: '500100732259', tax_id: '7707083893' },
      amount: 150000,
    };
    const redactedJson = pii.redactJson(payload);
    // Те же самые плейсхолдеры [INN_1] / [INN_2], что и в тексте выше!
    expect(redactedJson).toEqual({
      company: { inn: '[INN_1]', taxId: '[INN_2]', tax_id: '[INN_1]' },
      amount: 150000,
    });
    // Исходный объект не мутируется
    expect(payload.company.inn).toBe('7707083893');
    expect(pii.restoreJson(redactedJson)).toEqual(payload);
  });

  it('маскирует СНИЛС, банковские счета (20 цифр и JSON-поля) и паспорт РФ в контексте', () => {
    const pii = createPiiSession();
    const text = [
      'СНИЛС 123-456-789 01 и 112-233-445-95',
      'Р/с 40702810900000012345, физ 40817810099910004312, корр 30101810400000000225',
      'Паспорт РФ: 45 12 123456, паспорт №4512 654321',
      'Просто числа 45 12 123456 без контекста не трогаем',
    ].join('\n');

    const redacted = pii.redactText(text);
    expect(redacted).toContain('СНИЛС [SNILS_1] и [SNILS_2]');
    expect(redacted).toContain('Р/с [ACCOUNT_1], физ [ACCOUNT_2], корр [ACCOUNT_3]');
    expect(redacted).toContain('Паспорт РФ: [PASSPORT_1], паспорт №[PASSPORT_2]');
    expect(redacted).toContain('Просто числа 45 12 123456 без контекста не трогаем');
    expect(pii.restoreText(redacted)).toBe(text);

    const bankJson = {
      accountNumber: '40502810100000099999',
      checking_account: '40702810900000012345',
      rs: '40602810100000088888',
      ks: '30101810400000000225',
    };
    const redactedBank = pii.redactJson(bankJson);
    expect(redactedBank).toEqual({
      accountNumber: '[ACCOUNT_4]',
      checking_account: '[ACCOUNT_1]',
      rs: '[ACCOUNT_5]',
      ks: '[ACCOUNT_3]',
    });
    expect(pii.restoreJson(redactedBank)).toEqual(bankJson);
  });

  it('маскирует только 16-значные номера карт, проходящие проверку Луна', () => {
    expect(isValidLuhn('4242424242424242')).toBe(true);
    expect(isValidLuhn('4242424242424243')).toBe(false);
    expect(isValidLuhn('0000000000000000')).toBe(false);

    const pii = createPiiSession();
    const src = 'Карта1: 4242 4242 4242 4242, Карта2: 5500-0000-0000-0004, Не-карта: 1234 5678 1234 5678, Нули: 0000 0000 0000 0000';
    const redacted = pii.redactText(src);

    expect(redacted).toBe('Карта1: [CARD_1], Карта2: [CARD_2], Не-карта: 1234 5678 1234 5678, Нули: 0000 0000 0000 0000');
    expect(pii.restoreText(redacted)).toBe(src);
  });

  it('НЕ портит номера записей, даты ISO-8601, UUID, URL/хэши и обычные денежные суммы', () => {
    const pii = createPiiSession();
    const safeText = [
      'Задача #12345 и #60225',
      'Дата: 2026-12-27T10:00:00Z и 2026-12-27T10:00:00+03:00 и 2026-12-27',
      'UUID: 550e8400-e29b-41d4-a716-446655440000 и 12345678-1234-1234-1234-123456789012',
      'Ссылки: https://app.teamerp.ru/#view=records&id=12345 и #view=board&id=42',
      'Суммы: 150000 руб., 1 500 000 ₽, 8 500 000,00, +150000',
      'Картинка: logo@2x.png',
    ].join('\n');

    expect(pii.redactText(safeText)).toBe(safeText);
    expect(pii.stats()).toEqual({ totalRedacted: 0, uniqueValues: 0, byType: {} });
  });

  it('идемпотентен на уже замаскированном тексте, изолирует сессии и не ломает неизвестные токены', () => {
    const s1 = createPiiSession();
    const s2 = createPiiSession();

    const once = s1.redactText('Почта a@test.ru');
    const twice = s1.redactText(once);
    expect(once).toBe('Почта [EMAIL_1]');
    expect(twice).toBe('Почта [EMAIL_1]');
    expect(s1.stats().totalRedacted).toBe(1);
    expect(s1.stats().uniqueValues).toBe(1);

    // Другая сессия не знает токены первой
    expect(s2.restoreText('[EMAIL_1]')).toBe('[EMAIL_1]');
    // Выдуманный моделью токен остаётся как есть
    expect(s1.restoreText('Проверьте [EMAIL_1] и [EMAIL_99]')).toBe('Проверьте a@test.ru и [EMAIL_99]');
  });
});
