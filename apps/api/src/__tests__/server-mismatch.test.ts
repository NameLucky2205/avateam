import { describe, expect, it } from 'vitest';
import { mismatchOf, registrableDomain } from '../email/server-mismatch.js';

/**
 * Сверка «куда приходит почта» с «откуда мы её читаем».
 *
 * Ровно этой сверки не хватило 10.09.2026: домен example.com перевели на Beget,
 * а ящик в ERP остался на imap.yandex.ru — соединение проходило, писем не было,
 * и одиннадцать дней никто не понимал почему.
 *
 * Ошибка в обе стороны дорогая: ложная тревога учит не верить предупреждениям,
 * а пропуск оставляет человека без почты.
 */
describe('домен хоста', () => {
  it('отбрасывает поддомены', () => {
    expect(registrableDomain('mx1.beget.com')).toBe('beget.com');
    expect(registrableDomain('imap.yandex.ru')).toBe('yandex.ru');
  });

  it('домены второго уровня вроде co.uk не режет пополам', () => {
    expect(registrableDomain('mx.example.co.uk')).toBe('example.co.uk');
  });

  it('переживает точку на конце и верхний регистр — DNS отдаёт и такое', () => {
    expect(registrableDomain('MX1.Beget.COM.')).toBe('beget.com');
  });
});

describe('несовпадение сервера приёма с MX домена', () => {
  it('случай a@example.com: MX на Beget, читаем с Яндекса', () => {
    const r = mismatchOf('imap.yandex.ru', ['mx1.beget.com', 'mx2.beget.com']);

    expect(r).toEqual({ mxDomain: 'beget.com', suggestedImap: 'imap.beget.com' });
  });

  it('тот же провайдер — молчим, даже если имена хостов разные', () => {
    expect(mismatchOf('imap.beget.com', ['mx1.beget.com'])).toBeNull();
    expect(mismatchOf('imap.yandex.ru', ['mx.yandex.ru'])).toBeNull();
  });

  it('DNS не ответил — не выдумываем переезд', () => {
    expect(mismatchOf('imap.yandex.ru', [])).toBeNull();
  });

  it('совпал хотя бы один MX — считаем, что всё на месте (запасной MX бывает чужим)', () => {
    expect(mismatchOf('imap.yandex.ru', ['mx.backup-provider.net', 'mx.yandex.ru'])).toBeNull();
  });

  it('Microsoft: приём с office365, доставка на protection.outlook — один провайдер, не тревога', () => {
    expect(mismatchOf('outlook.office365.com', ['outlook-com.olc.protection.outlook.com'])).toBeNull();
  });

  it('Google и Яндекс под своими вторыми именами тоже не путаются', () => {
    expect(mismatchOf('imap.gmail.com', ['aspmx.l.google.com'])).toBeNull();
    expect(mismatchOf('imap.yandex.ru', ['mx.yandex.net'])).toBeNull();
  });

  it('подсказку строим по самому приоритетному MX', () => {
    const r = mismatchOf('outlook.office365.com', ['mx1.beget.com', 'mx.backup.net']);

    expect(r?.suggestedImap).toBe('imap.beget.com');
  });
});
