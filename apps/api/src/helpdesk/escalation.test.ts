import { describe, expect, it } from 'vitest';
import type { SlaSchedule } from '@avateam/shared';
import { escalationAt, escalationNote, escalationRecipients, escalationText } from './escalation.js';

/** Якутск: рабочие дни пн–пт, 09:00–18:00 (UTC+9). */
const WORKDAY: SlaSchedule = { timeZone: 'Asia/Yakutsk', days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };

describe('escalationAt — когда сообщить руководителю, что обращение так никто и не взял', () => {
  it('без расписания — тот же срок SLA ещё раз от момента просрочки: час на ответ — через час после просрочки', () => {
    expect(escalationAt('2026-10-14T16:32:57.000Z', 60, null)).toBe('2026-10-14T17:32:57.000Z');
  });

  it('с рабочим временем — ночь и выходные не считаются: просрочка в пятницу в 17:30 → понедельник 09:30', () => {
    // Пятница 16.10.2026 17:30 по Якутску = 08:30 UTC; понедельник 19.10.2026 09:30 = 00:30 UTC.
    expect(escalationAt('2026-10-16T08:30:00.000Z', 60, WORKDAY)).toBe('2026-10-19T00:30:00.000Z');
  });

  it('у статуса нет срока — эскалировать не от чего', () => {
    expect(escalationAt('2026-10-14T16:32:57.000Z', null, null)).toBeNull();
    expect(escalationAt('2026-10-14T16:32:57.000Z', 0, null)).toBeNull();
  });

  it('непонятный момент просрочки — не эскалируем, чем эскалировать «никогда» или «сейчас»', () => {
    expect(escalationAt('не дата', 60, null)).toBeNull();
  });
});

describe('escalationRecipients — кому сообщить', () => {
  it('руководителям (владелец и администраторы-люди)', () => {
    expect(escalationRecipients([1, 81], [100, 101])).toEqual({ to: 'supervisors', ids: [1, 81] });
  });

  it('руководителей нет — снова всей линии: молча не теряем', () => {
    expect(escalationRecipients([], [100, 101])).toEqual({ to: 'line', ids: [100, 101] });
  });

  it('никого — пустой список, а не ошибка', () => {
    expect(escalationRecipients([], [])).toEqual({ to: 'line', ids: [] });
  });
});

describe('тексты эскалации', () => {
  it('уведомление называет номер и тему и говорит, что линии уже напоминали', () => {
    expect(escalationText(60627, 'Issue 96270663')).toBe(
      'Обращение №60627 никто не взял и после напоминания линии — клиент ждёт ответа: «Issue 96270663»');
  });

  it('запись в ленте — кому сообщили', () => {
    expect(escalationNote(['Иван Соколов', 'Сергей'], 'supervisors')).toBe(
      'срок ответа прошёл, обращение никто не взял — сообщено руководителям: Иван Соколов, Сергей');
    expect(escalationNote(['Иван Морозов'], 'line')).toBe(
      'срок ответа прошёл, обращение никто не взял — руководителей нет, ещё раз сообщено линии: Иван Морозов');
    expect(escalationNote([], 'line')).toBe('срок ответа прошёл, обращение никто не взял — сообщить некому');
  });
});
