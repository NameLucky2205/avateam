import { describe, it, expect } from 'vitest';
import { ownText, extractPhone, extractOrganization, parseSignature } from '../src/email/signature-parse.js';

/**
 * Разбор подписи письма. Самое опасное здесь — процитированное исходное письмо:
 * в ответе клиента лежит НАША подпись, и телефон оттуда попал бы в карточку
 * клиента как его собственный. Такую ошибку в данных потом не отличить от правды.
 */
describe('собственный текст отправителя', () => {
  it('отсекает английскую цитату Outlook', () => {
    const text = `Сегодня в 12:00?

-----Original Message-----
From: support@example.com
С уважением, Петров Иван
тел.: +79001112233`;
    const own = ownText(text);
    expect(own).toBe('Сегодня в 12:00?');
    expect(own).not.toContain('9001112233');
  });

  it('отсекает русскую цитату и строки со «>»', () => {
    const text = `Добрый день, согласовано.

> Ранее писали: тел. +7 495 111-22-33
От: Иванов <i@example.com>
тел.: +7 999 000-11-22`;
    expect(ownText(text)).toBe('Добрый день, согласовано.');
  });

  it('письмо без цитаты остаётся целиком', () => {
    expect(ownText('Здравствуйте!\nтел.: +7 999 123-45-67')).toContain('999');
  });

  it('пустое тело даёт пустую строку', () => {
    expect(ownText(null)).toBe('');
    expect(ownText('   ')).toBe('');
  });
});

describe('телефон', () => {
  it('распознаёт распространённые записи и приводит к единому виду', () => {
    expect(extractPhone('тел.: +7 (495) 123-45-67')).toBe('+74951234567');
    expect(extractPhone('Тел: 8 999 123 45 67')).toBe('+79991234567');
    expect(extractPhone('моб. +79001112233')).toBe('+79001112233');
    expect(extractPhone('+7-812-555-66-77')).toBe('+78125556677');
  });

  it('ИНН и прочие длинные числа телефоном не становятся', () => {
    expect(extractPhone('ИНН 7701234567 КПП 770101001')).toBeNull();
    expect(extractPhone('счёт № 40702810900000012345')).toBeNull();
  });

  it('нет телефона — нет и выдумки', () => {
    expect(extractPhone('С уважением, Иван')).toBeNull();
  });
});

describe('организация', () => {
  it('берёт название с формой собственности', () => {
    expect(extractOrganization('Проектный менеджер ООО "Пример"')).toBe('ООО Пример');
    expect(extractOrganization('Директор АО «Вектор»')).toBe('АО Вектор');
    expect(extractOrganization('ИП Иванов Иван Иванович')).toBe('ИП Иванов Иван Иванович');
  });

  it('без формы собственности ничего не выдумывает', () => {
    expect(extractOrganization('Компания Ромашка')).toBeNull();
  });
});

describe('разбор письма целиком', () => {
  it('на реальном ответе не берёт данные из нашей же подписи', () => {
    const real = `Сегодня в 12:00?

-----Original Message-----
From: support@example.com <support@example.com>
To: Смирнов Алексей Петрович <a.smirnov@client.example.com>

С уважением,
Петров Иван Сергеевич
Проектный менеджер ООО "Пример"
тел.: +79001112233`;
    expect(parseSignature(real)).toEqual({ phone: null, organization: null });
  });

  it('из собственной подписи данные берутся', () => {
    const letter = `Добрый день! Договор подписан.

С уважением,
Смирнов Алексей Петрович
Руководитель отдела ООО "Вектор-Плюс"
тел.: +7 (846) 300-11-22`;
    expect(parseSignature(letter)).toEqual({ phone: '+78463001122', organization: 'ООО Вектор-Плюс' });
  });
});
