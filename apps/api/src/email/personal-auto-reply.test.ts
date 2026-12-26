import { describe, it, expect } from 'vitest';
import {
  autoReplySettingsOf, autoReplySkipReason, autoReplySubject, withinAutoReplyPeriod,
} from './personal-auto-reply.js';

// Аудит почты 16.10.2026, M7: «Автоответ активен» — а отвечать было некому.
const on = autoReplySettingsOf({
  autoReplyEnabled: true, autoReplyFrom: '2026-10-20', autoReplyTo: '2026-10-31',
  autoReplySubject: '', autoReplyText: 'Я в отпуске до 31 октября.',
});
const mail = { fromEmail: 'client@x.ru', subject: 'Счёт', headers: new Map<string, unknown>(), boxAddress: 'me@example.com' };
const inside = new Date('2026-10-25T09:00:00Z');

describe('autoReplySettingsOf', () => {
  it('битые даты и мусор — без границ и выключено', () => {
    expect(autoReplySettingsOf({ autoReplyEnabled: 'yes', autoReplyFrom: 'me@x.ru' }))
      .toEqual({ enabled: false, from: null, to: null, subject: '', text: '' });
    expect(autoReplySettingsOf(null).enabled).toBe(false);
  });
});

describe('withinAutoReplyPeriod', () => {
  it('границы включительно и по поясу сотрудника', () => {
    // 19.10 21:30 UTC — во Владивостоке уже 20.10: период начался.
    expect(withinAutoReplyPeriod(on, new Date('2026-10-19T21:30:00Z'), 'Asia/Vladivostok')).toBe(true);
    expect(withinAutoReplyPeriod(on, new Date('2026-10-19T21:30:00Z'), 'Europe/Moscow')).toBe(true);
    expect(withinAutoReplyPeriod(on, new Date('2026-10-19T20:30:00Z'), 'Europe/Moscow')).toBe(false);
    expect(withinAutoReplyPeriod(on, new Date('2026-11-01T00:30:00Z'), 'Europe/Moscow')).toBe(false);
  });
});

describe('autoReplySkipReason', () => {
  it('живому человеку в период — отвечаем', () => {
    expect(autoReplySkipReason(on, mail, inside, 'Europe/Moscow')).toBeNull();
  });

  it('выключен, без текста, вне периода — молчим', () => {
    expect(autoReplySkipReason({ ...on, enabled: false }, mail, inside, 'UTC')).toBe('выключен');
    expect(autoReplySkipReason({ ...on, text: '' }, mail, inside, 'UTC')).toBe('нет текста');
    expect(autoReplySkipReason(on, mail, new Date('2026-12-01T00:00:00Z'), 'UTC')).toBe('вне периода');
  });

  it('роботам, рассылкам, автоответам и самому себе не отвечаем', () => {
    expect(autoReplySkipReason(on, { ...mail, fromEmail: 'noreply@bank.ru' }, inside, 'UTC')).toBe('служебный адрес');
    expect(autoReplySkipReason(on, { ...mail, fromEmail: 'ME@example.com' }, inside, 'UTC')).toBe('письмо от самого себя');
    expect(autoReplySkipReason(on, { ...mail, headers: new Map([['auto-submitted', 'auto-replied']]) }, inside, 'UTC'))
      .toBe('рассылка или автоответ');
    expect(autoReplySkipReason(on, { ...mail, headers: new Map([['list-unsubscribe', '<mailto:u@x>']]) }, inside, 'UTC'))
      .toBe('рассылка или автоответ');
  });
});

describe('autoReplySubject', () => {
  it('своя тема важнее, иначе «Re: …» без повтора', () => {
    expect(autoReplySubject('Меня нет', 'Счёт')).toBe('Меня нет');
    expect(autoReplySubject('', 'Счёт')).toBe('Re: Счёт');
    expect(autoReplySubject('', 'RE: Счёт')).toBe('RE: Счёт');
  });
});
