// Отправитель для правил «рассылка» и «спам» (AVA: рассылки в очереди
// обращений, 23.11.2026): основной домен, а у бесплатной почты — сам адрес.
import { describe, expect, it } from 'vitest';
import { registrableDomain, senderKey, senderMatches } from './sender-key.js';

describe('registrableDomain — основной домен адреса', () => {
  it('поддомены рассыльщика сводятся к одному домену', () => {
    expect(registrableDomain('s3.promo.example')).toBe('promo.example');
    expect(registrableDomain('smtp-01.promo.example')).toBe('promo.example');
    expect(registrableDomain('inbox0002.partners.exchangepartner.com')).toBe('exchangepartner.com');
    expect(registrableDomain('clinic.ru')).toBe('clinic.ru');
  });

  it('зоны второго уровня (msk.ru, gov.ru, co.uk) — по списку публичных суффиксов', () => {
    expect(registrableDomain('mail.clinic.msk.ru')).toBe('clinic.msk.ru');
    expect(registrableDomain('minzdrav.gov.ru')).toBe('minzdrav.gov.ru');
    expect(registrableDomain('shop.co.uk')).toBe('shop.co.uk');
    expect(registrableDomain('a.b.shop.co.uk')).toBe('shop.co.uk');
  });

  it('региональные зоны, которых нет в списке суффиксов, — тоже зоны: не блокируем весь регион', () => {
    expect(registrableDomain('mail.somesite.nnov.ru')).toBe('somesite.nnov.ru');
    expect(registrableDomain('crb.nsk.ru')).toBe('crb.nsk.ru');
    expect(registrableDomain('hospital.kazan.ru')).toBe('hospital.kazan.ru');
    // Сам адрес зоны (почта на nnov.ru) — узнаём по нему целиком.
    expect(registrableDomain('nnov.ru')).toBe('nnov.ru');
  });

  it('пустое и одна метка — как есть', () => {
    expect(registrableDomain('')).toBe('');
    expect(registrableDomain('localhost')).toBe('localhost');
  });
});

describe('senderKey — по чему узнавать отправителя', () => {
  it('корпоративная почта — основной домен', () => {
    expect(senderKey('kp@smtp-01.promo.example')).toEqual({ kind: 'domain', value: 'promo.example' });
    expect(senderKey(' Ivan@Clinic.RU ')).toEqual({ kind: 'domain', value: 'clinic.ru' });
  });

  it('бесплатная почта — только сам адрес: домен gmail.com блокировать нельзя', () => {
    expect(senderKey('User.Test62@Outlook.com')).toEqual({ kind: 'address', value: 'user.test62@outlook.com' });
    expect(senderKey('ivan@mail.ru')).toEqual({ kind: 'address', value: 'ivan@mail.ru' });
    expect(senderKey('x@googlemail.com')).toEqual({ kind: 'address', value: 'x@googlemail.com' });
  });

  it('бесплатная почта в любой зоне узнаётся по названию сервиса', () => {
    expect(senderKey('a@yahoo.co.uk')).toEqual({ kind: 'address', value: 'a@yahoo.co.uk' });
    expect(senderKey('b@ukr.net')).toEqual({ kind: 'address', value: 'b@ukr.net' });
    expect(senderKey('c@tut.by')).toEqual({ kind: 'address', value: 'c@tut.by' });
    expect(senderKey('d@hotmail.ru')).toEqual({ kind: 'address', value: 'd@hotmail.ru' });
    expect(senderKey('e@tutanota.com')).toEqual({ kind: 'address', value: 'e@tutanota.com' });
  });

  it('без адреса — null', () => {
    expect(senderKey('')).toBeNull();
    expect(senderKey('без-собачки')).toBeNull();
    expect(senderKey('user@')).toBeNull();
    expect(senderKey(null)).toBeNull();
  });
});

describe('senderMatches — то же ли это отправитель', () => {
  it('домен ловит все поддомены, но не похожие домены', () => {
    const key = { kind: 'domain', value: 'promo.example' } as const;
    expect(senderMatches(key, 'kp@s17.promo.example')).toBe(true);
    expect(senderMatches(key, 'kp@promo.example')).toBe(true);
    expect(senderMatches(key, 'kp@notpromo.example')).toBe(false);
    expect(senderMatches(key, 'kp@promo.example.evil.com')).toBe(false);
  });

  it('адрес — только он сам', () => {
    const key = { kind: 'address', value: 'user.test62@outlook.com' } as const;
    expect(senderMatches(key, 'USER.TEST62@outlook.com')).toBe(true);
    expect(senderMatches(key, 'other@outlook.com')).toBe(false);
  });
});
