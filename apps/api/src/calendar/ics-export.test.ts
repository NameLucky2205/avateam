import { describe, expect, it } from 'vitest';
import { buildIcs } from './ics-export.js';

/** Разворачивает RFC 5545 свёрнутые строки для проверки логических строк .ics. */
function unfoldLines(ics: string): string[] {
  const out: string[] = [];
  for (const line of ics.replace(/\r\n/g, '\n').split('\n')) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

const base = {
  uid: 'meeting-1-42@avateam',
  title: 'Планёрка',
  startAt: new Date('2026-12-28T10:00:00.000Z'),
  endAt: new Date('2026-12-28T11:00:00.000Z'),
  allDay: false,
  method: 'REQUEST' as const,
};

describe('buildIcs: кодирование параметра CN по RFC 5545 §3.2 и RFC 6868 (#549)', () => {
  it('заключает CN с запятой, двоеточием или точкой с запятой в двойные кавычки без обратных слэшей', () => {
    const ics = buildIcs({
      ...base,
      organizer: { email: 'a@example.com', name: 'Отдел: продажи' },
      attendees: [
        { email: 'b@example.com', name: 'Иванов, Иван' },
        { email: 'c@example.com', name: 'Команда; разработка' },
      ],
    });
    const lines = unfoldLines(ics);

    expect(lines).toContain('ORGANIZER;CN="Отдел: продажи":mailto:a@example.com');
    expect(lines).toContain(
      'ATTENDEE;CN="Иванов, Иван";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:b@example.com',
    );
    expect(lines).toContain(
      'ATTENDEE;CN="Команда; разработка";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:c@example.com',
    );
    // Убеждаемся, что текстовое экранирование \, / \; больше не попадает в CN.
    expect(ics).not.toContain('Иванов\\,');
    expect(ics).not.toContain('Команда\\;');
  });

  it('кодирует двойные кавычки, переводы строк и ^ в CN по RFC 6868 без разрыва строки ICS', () => {
    const ics = buildIcs({
      ...base,
      organizer: { email: 'a@example.com', name: 'Иван "Босс", отдел: продаж' },
      attendees: [
        { email: 'b@example.com', name: 'Иван "Руководитель" Петров' },
        { email: 'c@example.com', name: 'Первая\r\nВторая\nТретья^2' },
      ],
    });
    const lines = unfoldLines(ics);

    expect(lines).toContain('ORGANIZER;CN="Иван ^\'Босс^\', отдел: продаж":mailto:a@example.com');
    expect(lines).toContain(
      "ATTENDEE;CN=Иван ^'Руководитель^' Петров;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:b@example.com",
    );
    expect(lines).toContain(
      'ATTENDEE;CN=Первая^nВторая^nТретья^^2;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:c@example.com',
    );
  });

  it('сохраняет простое имя без лишних кавычек, не удваивает слэш в CN и пропускает пустой CN', () => {
    const ics = buildIcs({
      ...base,
      organizer: { email: 'a@example.com', name: 'Иван Петров' },
      attendees: [
        { email: 'b@example.com', name: 'Отдел\\продаж' },
        { email: 'c@example.com', name: '   ' },
      ],
    });
    const lines = unfoldLines(ics);

    expect(lines).toContain('ORGANIZER;CN=Иван Петров:mailto:a@example.com');
    expect(lines).toContain(
      'ATTENDEE;CN=Отдел\\продаж;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:b@example.com',
    );
    expect(lines).toContain(
      'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:c@example.com',
    );
  });

  it('удаляет управляющие символы C0/DEL из UID, email и текстовых полей без потери экранированных переносов', () => {
    const ics = buildIcs({
      ...base,
      uid: 'uid-1\r\nX-INJECTED:1\x00\x07\x1B\x7F@avateam',
      title: 'Синк\x00\x07\x08\x0B\x0C\x1F\x7F команды\nчасть 2',
      location: 'Зал\tА\x01\x7F',
      description: 'Строка 1\r\nСтрока 2\x00\x1B',
      organizer: { email: 'org\x00\x07\r\nX-BAD:1\x7F@example.com', name: 'Организатор' },
      attendees: [{ email: 'guest\x09\x0B\x1F\x7F@example.com', name: 'Гость' }],
    });
    const lines = unfoldLines(ics);

    expect(lines).toContain('UID:uid-1X-INJECTED:1@avateam');
    expect(lines).toContain('SUMMARY:Синк команды\\nчасть 2');
    expect(lines).toContain('LOCATION:ЗалА');
    expect(lines).toContain('DESCRIPTION:Строка 1\\nСтрока 2');
    expect(lines).toContain('ORGANIZER;CN=Организатор:mailto:orgX-BAD:1@example.com');
    expect(lines).toContain(
      'ATTENDEE;CN=Гость;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:guest@example.com',
    );
    expect(lines.some((line) => line.startsWith('X-INJECTED:') || line.startsWith('X-BAD:'))).toBe(false);
    // В логических строках не должно оставаться C0/DEL управляющих символов.
    for (const line of lines) {
      expect(line).not.toMatch(/[\x00-\x1F\x7F]/);
    }
  });
});
