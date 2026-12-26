import { describe, expect, it } from 'vitest';
import type { ChannelStatusSummary } from '@avateam/shared';
import { channelAttention, channelStateHint, channelStateTone } from './channel-status';

function status(overrides: Partial<ChannelStatusSummary>): ChannelStatusSummary {
  return {
    channel: 'telegram', label: 'Telegram', state: 'disconnected', configured: false, canSend: false,
    points: 0, lastInboundAt: null, lastError: '', hint: '', ...overrides,
  };
}

describe('подсказка состояния канала', () => {
  it('у неподключённого канала — «не подключён», без домыслов о сообщениях', () => {
    expect(channelStateHint(status({}))).toBe('Telegram: не подключён');
    expect(channelStateTone(status({}))).toBe('off');
  });

  it('у подключённого канала — сколько точек и когда было последнее сообщение', () => {
    const hint = channelStateHint(status({ state: 'connected', configured: true, points: 1, lastInboundAt: '2026-11-23T11:40:00.000Z' }));
    expect(hint).toMatch(/^Telegram: 1 бот, последнее сообщение 23\.11\.2026/);
    expect(channelStateTone(status({ state: 'connected', configured: true, points: 1 }))).toBe('ok');
  });

  it('подключён, но сообщений ещё не было — так и пишет', () => {
    expect(channelStateHint(status({ state: 'connected', configured: true, points: 2 }))).toBe('Telegram: 2 бота, сообщений ещё не было');
  });

  it('у почты считает ящики, у телефона — АТС', () => {
    expect(channelStateHint(status({ channel: 'email', label: 'Email', state: 'connected', configured: true, points: 5 }))).toBe('Email: 5 ящиков, сообщений ещё не было');
    expect(channelStateHint(status({ channel: 'phone', label: 'Телефон', state: 'connected', configured: true, points: 0, lastInboundAt: '2026-11-23T08:07:00.000Z' })))
      .toMatch(/^Телефон: АТС подключена, последний звонок 23\.11\.2026/);
  });

  it('ошибка — в подсказке целиком, тон — ошибка', () => {
    const broken = status({ state: 'error', configured: true, points: 1, lastError: 'Telegram не отвечает. Повторите попытку через минуту.' });
    expect(channelStateHint(broken)).toBe('Telegram: ошибка — Telegram не отвечает. Повторите попытку через минуту.');
    expect(channelStateTone(broken)).toBe('error');
  });
});

describe('приём писем и поступление сообщений в журнал', () => {
  const mailSync = { failed: 0, stale: 0, unchecked: 0, latestSuccessAt: '2026-11-23T09:00:00.000Z' };
  const mail = status({ channel: 'email', label: 'Email', state: 'connected', configured: true, points: 3, mailSync });

  it('при успешном опросе пустой журнал не означает сбой приёма', () => {
    expect(channelStateHint(mail)).toContain('последний успешный опрос среди всех ящиков 23.11.2026');
    expect(channelStateHint(mail)).toContain('в журнале нет входящих писем');
    expect(channelStateTone(mail)).toBe('ok');
    expect(channelAttention([mail])).toBe('');
  });

  it('отличает частичный сбой от сбоя всех ящиков, не добавляет технические данные', () => {
    const partial = status({ ...mail, state: 'error', mailSync: { ...mailSync, failed: 1 }, lastError: 'internal mail error' });
    expect(channelStateTone(partial)).toBe('warning');
    expect(channelStateHint(partial)).toContain('ошибка приёма у 1 из 3');
    expect(channelStateHint(partial)).not.toContain('internal mail error');
    expect(channelAttention([partial])).toBe('Email — ошибка приёма у 1 из 3.');
    const all = { ...partial, mailSync: { ...mailSync, failed: 3 } };
    expect(channelStateTone(all)).toBe('error');
    expect(channelAttention([all])).toContain('ошибка приёма у 3 из 3');
  });

  it('один свежий опрос не маскирует остальные ящики без успешной проверки', () => {
    const mixed = { ...mail, mailSync: { ...mailSync, stale: 1, unchecked: 1 }, lastInboundAt: '2026-11-20T09:00:00.000Z' };
    expect(channelStateTone(mixed)).toBe('warning');
    expect(channelStateHint(mixed)).toContain('последнее сообщение 20.11.2026');
    expect(channelAttention([mixed])).toContain('больше суток без успешного опроса у 1 из 3');
    expect(channelAttention([mixed])).toContain('ещё нет успешного опроса у 1 из 3');
  });

  it('серверная настройка почты без ящиков не даёт зелёной точки', () => {
    const empty = { ...mail, points: 0, mailSync: { ...mailSync, latestSuccessAt: null } };
    expect(channelStateTone(empty)).toBe('off');
    expect(channelStateHint(empty)).toContain('нет включённых ящиков');
    expect(channelAttention([empty])).toContain('нет включённых ящиков');
    expect(channelAttention([{ ...empty, state: 'disconnected', configured: false }])).toBe('Не подключены: Email.');
  });
});

describe('строка внимания для администратора', () => {
  it('перечисляет неподключённые каналы и ошибки, подключённые не упоминает', () => {
    const text = channelAttention([
      status({ state: 'connected', configured: true, points: 1 }),
      status({ channel: 'max', label: 'MAX' }),
      status({ channel: 'whatsapp', label: 'WhatsApp' }),
      status({ channel: 'email', label: 'Email', state: 'error', configured: true, points: 1, lastError: 'Ящик не отвечает' }),
    ]);
    expect(text).toBe('Не подключены: MAX, WhatsApp. Ошибка: Email — Ящик не отвечает.');
  });

  it('когда всё подключено и без ошибок — пусто, строку не рисуем', () => {
    expect(channelAttention([status({ state: 'connected', configured: true, points: 1 })])).toBe('');
  });
});
