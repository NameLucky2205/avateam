import { describe, expect, it } from 'vitest';
import { channelKeyOf } from '../inbound.js';
import { deliveryPayload, targetFromInbound } from './reply.js';

describe('channelKeyOf', () => {
  it('понимает и ключ, и подпись из обращения', () => {
    expect(channelKeyOf('telegram')).toBe('telegram');
    expect(channelKeyOf('Telegram')).toBe('telegram');
    expect(channelKeyOf('MAX')).toBe('max');
    expect(channelKeyOf('WhatsApp')).toBe('whatsapp');
    expect(channelKeyOf('E-mail')).toBe('email');
    expect(channelKeyOf('Внутренний')).toBeUndefined();
    expect(channelKeyOf(null)).toBeUndefined();
  });
});

describe('targetFromInbound', () => {
  it('входящее из бота: канал, чат и бот', () => {
    expect(targetFromInbound({ channel: 'telegram', external_id: '501', bot_id: '7' }))
      .toEqual({ channel: 'telegram', to: '501', botId: 7 });
  });

  it('входящее без бота — отвечаем через бот из окружения', () => {
    expect(targetFromInbound({ channel: 'max', external_id: 700, bot_id: null })).toEqual({ channel: 'max', to: '700', botId: null });
  });

  it('письмо в ящик поддержки — отвечаем письмом с того же ящика, на адрес отправителя', () => {
    expect(targetFromInbound({ channel: 'email', external_id: '<m1@clinic.ru>', bot_id: null, via: '11',
      from_email: 'Ivan@Clinic.ru', subject: 'Не печатает касса' }))
      .toEqual({ channel: 'email', to: 'ivan@clinic.ru', botId: null, via: '11', subject: 'Не печатает касса' });
  });

  it('письмо без ящика поддержки или без адреса — ответить письмом не с чего', () => {
    expect(targetFromInbound({ channel: 'email', external_id: '<m1@x>', bot_id: null, from_email: 'a@b.ru' })).toBeNull();
    expect(targetFromInbound({ channel: 'email', external_id: '<m1@x>', bot_id: null, via: '11', from_email: 'не адрес' })).toBeNull();
  });

  it('звонок, пустой адрес и отсутствие входящих — отвечать некуда', () => {
    expect(targetFromInbound({ channel: 'phone', external_id: '+7999', bot_id: null })).toBeNull();
    expect(targetFromInbound({ channel: 'telegram', external_id: '  ', bot_id: null })).toBeNull();
    expect(targetFromInbound(undefined)).toBeNull();
  });

  it('мусор вместо номера бота не превращается в бота', () => {
    expect(targetFromInbound({ channel: 'telegram', external_id: '1', bot_id: 'abc' })?.botId).toBeNull();
    expect(targetFromInbound({ channel: 'telegram', external_id: '1', bot_id: '-3' })?.botId).toBeNull();
    expect(targetFromInbound({ channel: 'telegram', external_id: '1', bot_id: '1e21' })?.botId).toBeNull();
  });
});

describe('deliveryPayload — что лента помнит об отправке', () => {
  it('письмо: id в «Исходящих» и тема — по ним лента покажет, ушло ли оно', () => {
    expect(deliveryPayload({ channel: 'email', to: 'a@b.ru', botId: null, via: '11' },
      { channel: 'email', mail: { messageId: 42, subject: 'Re: касса [#7]' } }))
      .toEqual({ via: '11', messageId: 42, subject: 'Re: касса [#7]' });
  });

  it('мессенджер: только бот; не доставлено — без письма', () => {
    expect(deliveryPayload({ channel: 'telegram', to: '1', botId: 3 }, { channel: 'telegram' })).toEqual({ botId: 3 });
    expect(deliveryPayload({ channel: 'telegram', to: '1', botId: null }, null)).toEqual({});
    expect(deliveryPayload(null, null)).toEqual({});
  });
});
