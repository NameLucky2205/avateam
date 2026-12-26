import { describe, expect, it } from 'vitest';
import { parsePastedInvitation, parseSuggestionId } from '../src/calendar/suggestions.js';

describe('вставка приглашения в календарь', () => {
  it('ссылка Телемоста сохраняется без придуманного времени', () => {
    expect(parsePastedInvitation('https://telemost.yandex.ru/j/123456', 'Asia/Yakutsk'))
      .toMatchObject({ title: 'Яндекс Телемост', joinUrl: 'https://telemost.yandex.ru/j/123456', startAt: null, endAt: null, allDay: false });
  });

  it('распознаёт время текста в поясе пользователя', () => {
    expect(parsePastedInvitation('Обсуждение проекта\n06.10.2030 в 15:30\nhttps://zoom.us/j/123456', 'Asia/Yakutsk'))
      .toMatchObject({ title: 'Обсуждение проекта', startAt: '2030-10-06T06:30:00.000Z', joinUrl: 'https://zoom.us/j/123456' });
  });

  it('ссылка другой площадки остаётся ручным черновиком', () => {
    expect(parsePastedInvitation('https://video.example.test/meeting/abc', 'UTC'))
      .toMatchObject({ title: 'Встреча', startAt: null, joinUrl: 'https://video.example.test/meeting/abc', platformName: null });
  });

  it('вставленный ICS на весь день сохраняет дату в личном поясе', () => {
    const text = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nSUMMARY:Весь день\r\nDTSTART;VALUE=DATE:20260202\r\nDTEND;VALUE=DATE:20260203\r\nEND:VEVENT\r\nEND:VCALENDAR';
    expect(parsePastedInvitation(text, 'America/Los_Angeles')).toMatchObject({
      title: 'Весь день', startAt: '2026-02-02T08:00:00.000Z', endAt: '2026-02-03T08:00:00.000Z', allDay: true, fromIcs: true,
    });
  });

  it('приглашение с HTML-ссылкой сохраняет адрес подключения', () => {
    expect(parsePastedInvitation('<p>Встреча по проекту</p><p>06.10.2030 в 15:30</p><a href="https://zoom.us/j/123456">Подключиться</a>', 'UTC'))
      .toMatchObject({ title: 'Встреча по проекту', joinUrl: 'https://zoom.us/j/123456', startAt: '2030-10-06T15:30:00.000Z' });
  });

  it('декодирует HTML-разделитель параметров, сохраняя пароль видеовстречи', () => {
    for (const entity of ['&amp;', '&#38;', '&#x26;']) {
      const draft = parsePastedInvitation(`<p>Встреча 06.10.2030 в 15:00</p><a href='https://zoom.us/j/123?omn=abc${entity}pwd=example-token'>Войти</a>`, 'UTC');
      expect(new URL(draft.joinUrl!).searchParams.get('pwd')).toBe('example-token');
      expect(draft.joinUrl).toBe('https://zoom.us/j/123?omn=abc&pwd=example-token');
    }
  });

  it('показывает понятную ошибку для текста без встречи', () => {
    expect(() => parsePastedInvitation('Обычная заметка без даты и ссылки', 'UTC')).toThrow('Не удалось найти встречу');
  });

  it('принимает только целый идентификатор известного источника', () => {
    expect(parseSuggestionId('comment:42')).toEqual({ source: 'comment', sourceId: 42 });
    for (const id of ['mail:0', 'record:-1', 'comment:1.2', 'mail:9007199254740992', 'unknown:42']) {
      expect(() => parseSuggestionId(id)).toThrow('Некорректное приглашение');
    }
  });
});
