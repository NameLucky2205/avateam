import { describe, expect, it } from 'vitest';
import { clientReplyChannel } from './client-reply';

describe('clientReplyChannel', () => {
  it('обращение из почты — ответ письмом (с ящика поддержки, куда писал клиент)', () => {
    expect(clientReplyChannel({ channel: 'E-mail', channelKey: 'email', externalId: '<m1@clinic.ru>' })).toBe('E-mail');
  });

  it('обращение из бота: можно ответить в его мессенджер', () => {
    expect(clientReplyChannel({ channel: 'Telegram', channelKey: 'telegram', externalId: '501', botId: 3 })).toBe('Telegram');
    expect(clientReplyChannel({ channel: 'MAX', externalId: 700 })).toBe('MAX');
    expect(clientReplyChannel({ channel: 'WhatsApp', externalId: '79990001122' })).toBe('WhatsApp');
  });

  it('импорт из Планфикса, почта, звонок и обращение без адреса — поля ответа нет', () => {
    expect(clientReplyChannel({ channel: 'Внутренний' })).toBeNull();

    expect(clientReplyChannel({ channel: 'Телефон', externalId: '+7999' })).toBeNull();
    expect(clientReplyChannel({ channel: 'Telegram' })).toBeNull();
    expect(clientReplyChannel(undefined)).toBeNull();
  });
});
