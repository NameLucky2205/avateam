import { describe, it, expect } from 'vitest';
import {
  parseMeetingFromEmail, detectPlatform, detectMeetingTime, extractLinks, mergeIcs,
} from '../src/email/meeting-parse.js';

/**
 * Распознавание встречи в письме. Требование то же, что и к разбору договоров:
 * ничего не выдумывать. Пустое поле лучше, чем неверное время встречи —
 * по нему человек планирует день.
 */

// Синтетический шаблон письма-приглашения (СберДжаз).
const SBER = `Тема: Встреча по проекту "Демо-проект"

Чтобы подключиться как гость или с личного устройства, установите сертификаты:
https://www.gosuslugi.ru/crt

Подключиться в браузере по ссылке:
https://jazz.sberbank.ru/demo-room01?psw=DEMO_SYNTHETIC_PSW_123456

Для подключения по телефону:
Наберите 8-800-707-0070 и скажите «Подключи в SberJazz»
Номер конференции: 123456789
Пин-код: 1111

Для подключения из переговорных введите номер видеовстречи:
Номер: 123456789

Для подключения по номеру конференции:
Код конференции: demo-room01@jazz.sberbank.ru
Пароль: demopass`;

describe('письмо-приглашение: площадка и ссылки', () => {
  it('узнаёт СберДжаз по ссылке', () => {
    expect(detectPlatform(SBER)?.platform).toBe('sberjazz');
    expect(detectPlatform(SBER)?.name).toBe('СберДжаз');
  });

  it('узнаёт другие распространённые площадки', () => {
    expect(detectPlatform('ссылка https://telemost.yandex.ru/j/123')?.platform).toBe('telemost');
    expect(detectPlatform('https://us02web.zoom.us/j/8899')?.platform).toBe('zoom');
    expect(detectPlatform('https://meet.google.com/abc-defg-hij')?.platform).toBe('meet');
    expect(detectPlatform('https://teams.microsoft.com/l/meetup-join/x')?.platform).toBe('teams');
    expect(detectPlatform('обычное письмо без встреч')).toBeNull();
  });

  it('собирает ссылки без дублей и без служебных', () => {
    const links = extractLinks('см. https://a.example/x и https://a.example/x, а также https://b.example/unsubscribe?id=1');
    expect(links).toEqual(['https://a.example/x']);
  });

  it('обрезает знак препинания в конце ссылки', () => {
    expect(extractLinks('перейдите на https://jazz.sberbank.ru/demo-1.')).toEqual(['https://jazz.sberbank.ru/demo-1']);
  });
});

describe('письмо-приглашение: реквизиты подключения', () => {
  it('вытаскивает всё, что нужно для входа в конференцию', () => {
    const m = parseMeetingFromEmail({ subject: 'Встреча по проектам', text: SBER });
    expect(m).not.toBeNull();
    expect(m!.platformName).toBe('СберДжаз');
    expect(m!.joinUrl).toBe('https://jazz.sberbank.ru/demo-room01?psw=DEMO_SYNTHETIC_PSW_123456');
    expect(m!.conferenceId).toBe('123456789');
    expect(m!.pin).toBe('1111');
    expect(m!.password).toBe('demopass');
    expect(m!.phone).toContain('800-707-0070');
  });

  it('название встречи берётся из темы письма', () => {
    const m = parseMeetingFromEmail({ subject: 'Встреча по проектам "Альфа" и "Бета"', text: SBER });
    expect(m!.title).toBe('Встреча по проектам "Альфа" и "Бета"');
  });

  it('ссылку на подключение выбирает по площадке, а не первую в письме', () => {
    // В письме первой идёт ссылка на сертификаты — она не должна стать ссылкой встречи.
    const m = parseMeetingFromEmail({ subject: 'Встреча', text: SBER });
    expect(m!.joinUrl).not.toContain('gosuslugi');
  });

  it('обычное письмо без признаков встречи не превращается в приглашение', () => {
    expect(parseMeetingFromEmail({ subject: 'Счёт на оплату', text: 'Направляем счёт во вложении.' })).toBeNull();
  });

  it('слово «встреча» и ссылка на карточку — не приглашение (жучок №123)', () => {
    expect(parseMeetingFromEmail({
      subject: 'Перенесённая встреча не появляется в календаре',
      text: 'Шаги: https://erp.example.com/#view=calendar&rec=60730',
    })).toBeNull();
    expect(parseMeetingFromEmail({
      subject: 'Иван, благодарю!',
      text: 'Спасибо за встречу и подключение.\n--\nООО «Пример-ИТ» https://example.com',
    })).toBeNull();
  });

  it('встреча на время со ссылкой на свою площадку — приглашение с этой ссылкой', () => {
    const m = parseMeetingFromEmail({
      subject: 'Встреча по проекту', text: 'Встреча 06.10.2030 в 15:30, ссылка https://video.example.test/room', timeZone: 'UTC',
    });
    expect(m).toMatchObject({ startAt: '2030-10-06T15:30:00.000Z', joinUrl: 'https://video.example.test/room' });
  });

  it('рассылка со ссылками, но без конференции и времени — не встреча', () => {
    const m = parseMeetingFromEmail({
      subject: 'Скидка 10% на всё',
      text: 'Смотрите товары: https://shop.example.com/sale',
    });
    expect(m).toBeNull();
  });
});

describe('письмо-приглашение: время', () => {
  it('понимает «03.08.2026 в 10:22»', () => {
    const { startAt } = detectMeetingTime('Встреча состоится 03.08.2026 в 10:22 по Москве');
    expect(startAt).toBe('2026-08-03T07:22:00.000Z');
  });

  it('понимает «5 сентября в 15:00» и берёт год из даты письма', () => {
    const now = new Date(2026, 7, 1);
    const { startAt } = detectMeetingTime('Приглашаем 5 сентября в 15:00', now);
    const d = new Date(startAt!);
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(8);
    expect(d.getDate()).toBe(5);
  });

  it('дата без года, уже прошедшая, относится к следующему году', () => {
    const now = new Date(2026, 11, 20);      // 20 декабря
    const { startAt } = detectMeetingTime('Встреча 10 января в 09:00', now);
    expect(new Date(startAt!).getFullYear()).toBe(2027);
  });

  it('если времени в письме нет — null, а не «сейчас»', () => {
    expect(detectMeetingTime('Подключайтесь по ссылке').startAt).toBeNull();
  });

  it('письмо со ссылкой на конференцию считается встречей даже без времени', () => {
    const m = parseMeetingFromEmail({ subject: 'Созвон', text: 'https://telemost.yandex.ru/j/55555' });
    expect(m).not.toBeNull();
    expect(m!.startAt).toBeNull();
    expect(m!.joinUrl).toContain('telemost');
  });

  it('«послезавтра в 15:00–16:00» распознаётся как +2 дня, а не как «завтра» (#642)', () => {
    // 27.12.2026 09:00 Asia/Yakutsk (UTC+9) = 2026-12-27T00:00:00.000Z
    const sentAt = '2026-12-27T00:00:00.000Z';
    const info = parseMeetingFromEmail({
      subject: 'Созвон по проекту',
      text: 'Встреча послезавтра в 15:00–16:00, ссылка https://telemost.yandex.ru/j/7788',
      sentAt,
      timeZone: 'Asia/Yakutsk',
    });
    expect(info?.startAt).toBe('2026-12-29T06:00:00.000Z');
    expect(info?.endAt).toBe('2026-12-29T07:00:00.000Z');
  });

  it('«послезавтра» корректно переходит через границу года, а «завтра» и «сегодня» дают +1 и +0 дней (#642)', () => {
    const dec30 = new Date('2026-12-30T08:00:00.000Z');
    expect(detectMeetingTime('Послезавтра в 10:30', dec30, 'UTC'))
      .toEqual({ startAt: '2027-01-01T10:30:00.000Z', endAt: null });
    expect(detectMeetingTime('Встреча завтра в 15:00', dec30, 'UTC'))
      .toEqual({ startAt: '2026-12-31T15:00:00.000Z', endAt: null });
    expect(detectMeetingTime('Встреча сегодня в 15:00', dec30, 'UTC'))
      .toEqual({ startAt: '2026-12-30T15:00:00.000Z', endAt: null });
  });

  it('слово «завтрак» / «позавтракал» не ловится как «завтра» (#642)', () => {
    const now = new Date('2026-12-27T08:00:00.000Z');
    expect(detectMeetingTime('Завтрак в 09:00', now, 'UTC')).toEqual({ startAt: null, endAt: null });
    expect(detectMeetingTime('Позавтракал в 09:00 и пришёл на работу', now, 'UTC')).toEqual({ startAt: null, endAt: null });
    expect(detectMeetingTime('Обсудим завтрашнюю встречу в 15:00', now, 'UTC')).toEqual({ startAt: null, endAt: null });
  });
});

describe('настоящее приглашение (.ics) уточняет письмо', () => {
  const ics = {
    title: 'Планёрка по проекту',
    startAt: '2026-09-01T07:00:00.000Z',
    endAt: '2026-09-01T08:00:00.000Z',
    location: 'https://telemost.yandex.ru/j/7788',
  };

  it('время и название берутся из приглашения, а не из текста', () => {
    const fromText = parseMeetingFromEmail({
      subject: 'Fwd: встреча',
      text: 'Ориентировочно 15 августа в 10:00, ссылку пришлю позже. https://jazz.sberbank.ru/x',
    });
    const merged = mergeIcs(fromText, ics);
    expect(merged.startAt).toBe(ics.startAt);
    expect(merged.endAt).toBe(ics.endAt);
    expect(merged.title).toBe('Планёрка по проекту');
    expect(merged.fromIcs).toBe(true);
  });

  it('реквизиты подключения из письма сохраняются', () => {
    const fromText = parseMeetingFromEmail({ subject: 'Встреча', text: SBER });
    const merged = mergeIcs(fromText, ics);
    expect(merged.pin).toBe('1111');
    expect(merged.conferenceId).toBe('123456789');
    // ссылка из письма важнее места из приглашения — она с паролем
    expect(merged.joinUrl).toContain('jazz.sberbank.ru');
  });

  it('приглашение без текста письма тоже даёт встречу', () => {
    const merged = mergeIcs(null, ics);
    expect(merged.startAt).toBe(ics.startAt);
    expect(merged.platformName).toBe('Яндекс Телемост');
    expect(merged.joinUrl).toBe(ics.location);
  });
});

/**
 * Жучок №209: в «Предложения встреч» попадали обращения поддержки и пересылки
 * без встречи — время бралось из заголовка цитаты («Отправлено: 15 октября
 * 2026 г. 10:32»), а не из приглашения.
 */
describe('время встречи не берётся из заголовков цитаты', () => {
  const sentAt = '2026-10-16T02:00:00.000Z';

  it('пересылка без приглашения — не встреча, даже со словом «подключиться» и датой в шапке цитаты', () => {
    const text = [
      'Добрый день! Сервис не передаёт показатель, просим подключиться и посмотреть.',
      '',
      '-----Original Message-----',
      'От: Иванова Елена <e@clinic.example>',
      'Отправлено: 15.10.2026 10:32',
      'Кому: support@example.com',
      'Тема: RE: Проверка интеграции',
    ].join('\n');
    expect(parseMeetingFromEmail({ subject: 'Fwd: RE: Проверка интеграции', text, sentAt })).toBeNull();
  });

  it('англоязычная шапка цитаты (Sent:/Date:) тоже не время встречи', () => {
    const text = 'Please join the meeting discussion below.\n\nFrom: John\nSent: 15.10.2026 10:32\nSubject: notes';
    expect(parseMeetingFromEmail({ subject: 'Re: notes', text, sentAt })).toBeNull();
  });

  it('«Дата:» в самом приглашении (без шапки цитаты) — это время встречи', () => {
    const text = 'Приглашаем на совещание по проекту.\nДата: 25.10.2026 15:00\nМесто: переговорная 3';
    const info = parseMeetingFromEmail({ subject: 'Совещание', text, sentAt, timeZone: 'UTC' });
    expect(info?.startAt).toBe('2026-10-25T15:00:00.000Z');
  });

  it('строка ответа «15.10.2026 10:32, Иван пишет:» — не время встречи', () => {
    const text = 'Просим подключиться к сервису.\n\n15.10.2026 10:32, Иван Петров пишет:\n> текст';
    expect(parseMeetingFromEmail({ subject: 'Re: сервис', text, sentAt })).toBeNull();
  });

  it('пересланное приглашение со временем в тексте по-прежнему встреча', () => {
    const text = [
      '---------- Пересылаемое сообщение ----------',
      'От: Петров <p@org.example>',
      'Дата: 15.10.2026 09:00',
      'Приглашаем на совещание 20.10.2026 в 14:00 по проекту.',
    ].join('\n');
    const info = parseMeetingFromEmail({ subject: 'Fwd: Совещание', text, sentAt, timeZone: 'UTC' });
    expect(info?.startAt).toBe('2026-10-20T14:00:00.000Z');
  });
});
