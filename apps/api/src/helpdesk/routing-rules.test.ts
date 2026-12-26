import { describe, expect, it } from 'vitest';
import { operatorsOnShift, routingCandidates, routingSettingsSchema } from './routing-rules.js';
const context = { channel: 'email', title: 'Не работает печать', text: 'Ошибка кассы', contactId: 12, counterpartyId: 30 };
describe('правила распределения обращений', () => {
  it('совмещает канал, тему, клиента, ключевые слова и навык', () => {
    const settings = routingSettingsSchema.parse({ rules: [{ id: 'cash', name: 'Кассы', channel: 'email',
      topic: 'ПЕЧАТЬ', clientIds: [30], keywords: ['кассы'], skill: 'кассы', responsibleId: 9 }],
    operatorSkills: [{ userId: 2, skills: ['Кассы'] }, { userId: 3, skills: ['Сеть'] }] });
    expect(routingCandidates(settings, context, [2, 3])).toEqual({ ids: [2], ruleId: 'cash', responsibleId: 9 });
    expect(routingCandidates(settings, { ...context, channel: 'telegram' }, [2, 3]).ids).toEqual([2, 3]);
  });
  it('первое подходящее правило имеет приоритет, отсутствие нужного навыка оставляет очередь', () => {
    const settings = routingSettingsSchema.parse({ rules: [{ id: 'first', name: 'Первое', skill: 'кассы' },
      { id: 'second', name: 'Второе', operatorIds: [2] }] });
    expect(routingCandidates(settings, context, [2, 3])).toEqual({ ids: [], ruleId: 'first', responsibleId: null });
  });
  it('не назначает человека вне операторов линии', () => {
    const settings = routingSettingsSchema.parse({ rules: [{ id: 'rule', name: 'Правило', operatorIds: [99] }] });
    expect(routingCandidates(settings, context, [2]).ids).toEqual([]);
  });
});

describe('источник обращения', () => {
  const box = { id: 'mail', name: 'Почта', channel: 'email', mailboxId: 7, operatorIds: [2] };
  const bot = { id: 'bot', name: 'Бот', channel: 'telegram', botId: 7, operatorIds: [3] };
  const settings = routingSettingsSchema.parse({ rules: [box, bot, { id: 'default', name: 'Общее' }] });
  it('сравнивает ящик и бот отдельно, даже при совпадении их номеров', () => {
    const mail = { ...context, via: '7' };
    const telegram = { ...context, channel: 'telegram', botId: '7' };
    expect(routingCandidates(settings, mail, [2, 3]).ids).toEqual([2]);
    expect(routingCandidates(settings, telegram, [2, 3]).ids).toEqual([3]);
    expect(routingCandidates(settings, { ...mail, via: '8', botId: '7' }, [2, 3]).ruleId).toBe('default');
    expect(routingCandidates(settings, { ...telegram, via: '7', botId: '8' }, [2, 3]).ruleId).toBe('default');
  });
  it.each([undefined, null, '', '07', '7abc', '7.0'])('не угадывает источник по значению %s', (via) => {
    const incoming = { ...context, via };
    expect(routingCandidates(settings, incoming, [2, 3]).ruleId).toBe('default');
  });
  it.each([{ ...box, channel: null }, { ...box, channel: 'telegram' }, { ...box, mailboxId: 0 },
    { ...bot, channel: 'email' }, { ...bot, channel: null }, { ...bot, mailboxId: 7 },
    { ...bot, botId: -1 }, { ...bot, botId: Number.MAX_SAFE_INTEGER + 1 }])('отклоняет несовместимые условия %o', (rule) => {
    expect(routingSettingsSchema.safeParse({ rules: [rule] }).success).toBe(false);
  });
});

describe('рабочие смены', () => {
  const shift = { days: [1], from: '09:00', to: '18:00' };
  const settings = (value: typeof shift) => ({ operatorSkills: [{ userId: 2, skills: [], shift: value }] });
  const active = (iso: string, value = shift) =>
    operatorsOnShift(routingSettingsSchema.parse(settings(value)), [2, 3], new Date(iso), 'Asia/Yakutsk');

  it('смотрит на пояс организации, начало включительно и конец исключительно', () => {
    expect(active('2026-12-13T23:59:59Z')).toEqual([3]);
    expect(active('2026-12-14T00:00:00Z')).toEqual([2, 3]);
    expect(active('2026-12-14T08:59:59Z')).toEqual([2, 3]);
    expect(active('2026-12-14T09:00:00Z')).toEqual([3]);
    expect(active('2026-12-15T00:00:00Z')).toEqual([3]);
  });
  it('для ночной смены день недели задаёт начало, включая переход с воскресенья на понедельник', () => {
    const night = { days: [7], from: '22:00', to: '06:00' };
    expect(active('2026-12-13T13:00:00Z', night)).toEqual([2, 3]);
    expect(active('2026-12-13T20:59:59Z', night)).toEqual([2, 3]);
    expect(active('2026-12-13T21:00:00Z', night)).toEqual([3]);
    expect(active('2026-12-14T13:00:00Z', night)).toEqual([3]);
  });
  it.each([{ days: [] }, { days: [1, 1] }, { days: [0] }, { days: [8] }, { from: '09:60' }, { to: '24:00' },
    { to: '09:00' }, { from: '' }])('проверяет часы и дни %o', (change) => {
    expect(routingSettingsSchema.safeParse(settings({ ...shift, ...change })).success).toBe(false);
  });
});
