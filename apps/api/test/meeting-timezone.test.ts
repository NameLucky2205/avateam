import { describe, expect, it } from 'vitest';
import { detectMeetingTime, parseMeetingFromEmail } from '../src/email/meeting-parse.js';

// Приглашение должно указывать тот же момент и на UTC-сервере, и у сотрудника
// в Якутске: время площадки не является местным временем машины разбора.
describe('время встречи из приглашения', () => {
  const reference = new Date('2026-10-06T08:00:00.000Z');

  it('явное московское время важнее часового пояса сотрудника', () => {
    expect(detectMeetingTime('13.10.2026 в 12:00 по Москве', reference, 'Asia/Yakutsk').startAt)
      .toBe('2026-10-13T09:00:00.000Z');
  });

  it('непомеченное время относится к явно переданному поясу', () => {
    expect(detectMeetingTime('13 октября 2026 в 12:00', reference, 'Asia/Yakutsk').startAt)
      .toBe('2026-10-13T03:00:00.000Z');
  });

  it('распознаёт UTC-сдвиг в приглашении', () => {
    expect(detectMeetingTime('13 октября 2026 в 12:00 (UTC+03:00)', reference, 'UTC').startAt)
      .toBe('2026-10-13T09:00:00.000Z');
  });

  it('понимает ISO-дату с явно заданным часовым поясом', () => {
    expect(detectMeetingTime('Начало: 2026-10-13T12:00:00+03:00', reference, 'Asia/Yakutsk').startAt)
      .toBe('2026-10-13T09:00:00.000Z');
  });

  it('ISO с явным смещением не зависит от разрыва местного времени при переходе на летнее', () => {
    expect(detectMeetingTime('Встреча 2030-03-31T02:30:00Z', reference, 'Europe/Berlin').startAt)
      .toBe('2030-03-31T02:30:00.000Z');
  });

  it('конец рядом с ISO-началом использует пояс приглашения, а не пользователя', () => {
    expect(detectMeetingTime('2030-10-06T15:00:00+03:00 - 16:00', reference, 'Asia/Yakutsk'))
      .toEqual({ startAt: '2030-10-06T12:00:00.000Z', endAt: '2030-10-06T13:00:00.000Z' });
  });

  it('понимает дату без года и завтра от даты сообщения', () => {
    expect(detectMeetingTime('13.10 в 12:00', reference, 'UTC').startAt)
      .toBe('2026-10-13T12:00:00.000Z');
    expect(detectMeetingTime('Завтра в 12:00', reference, 'Asia/Yakutsk').startAt)
      .toBe('2026-10-07T03:00:00.000Z');
  });

  it('не нормализует несуществующий день и неверные часы в другие даты', () => {
    for (const text of ['31.02.2026 в 12:00', '13.10.2026 в 25:00', '13.10.2026 в 12:90']) {
      expect(detectMeetingTime(text, reference, 'UTC').startAt).toBeNull();
    }
  });

  it('сохраняет явно указанный конец встречи', () => {
    const result = parseMeetingFromEmail({
      subject: 'Обсуждение проекта',
      text: '13 октября 2026 с 12:00 до 13:30 мск https://telemost.yandex.ru/j/123456',
      sentAt: reference.toISOString(), timeZone: 'Asia/Yakutsk',
    });
    expect(result?.startAt).toBe('2026-10-13T09:00:00.000Z');
    expect(result?.endAt).toBe('2026-10-13T10:30:00.000Z');
  });

  it('узнаёт актуальный адрес Телемоста и оставляет неизвестное время пустым', () => {
    const result = parseMeetingFromEmail({
      subject: 'Встреча', text: 'https://telemost.360.yandex.ru/j/123456', timeZone: 'Asia/Yakutsk',
    });
    expect(result?.platform).toBe('telemost');
    expect(result?.joinUrl).toBe('https://telemost.360.yandex.ru/j/123456');
    expect(result?.startAt).toBeNull();
  });

  it('номер комнаты в ссылке не превращается в телефон, настоящий телефон сохраняется', () => {
    const joinUrl = 'https://telemost.yandex.ru/j/12345678901234567890123456789012';
    expect(parseMeetingFromEmail({ subject: 'Встреча', text: joinUrl, timeZone: 'UTC' })?.phone).toBeNull();
    expect(parseMeetingFromEmail({
      subject: 'Встреча', text: `${joinUrl}\nТелефон: +7 (800) 123-45-67`, timeZone: 'UTC',
    })?.phone).toBe('+7 (800) 123-45-67');
  });
});
