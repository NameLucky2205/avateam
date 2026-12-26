import { describe, expect, it } from 'vitest';
import { parseMaxBotUpdate, parseTelegramBotUpdate, parseWazzupWebhook } from './updates.js';

const tgFrom = { id: 501, is_bot: false, first_name: 'Анна', last_name: 'Петрова', username: 'anna_p' };
const tgChat = { id: 501, type: 'private' };

describe('parseTelegramBotUpdate', () => {
  it('текст из личного чата — сообщение с ключом обновления, чатом и отправителем', () => {
    const update = { update_id: 9001, message: { message_id: 7, chat: tgChat, from: tgFrom, text: 'Не работает ЛИС' } };
    expect(parseTelegramBotUpdate(update)).toEqual({
      kind: 'message', key: 'u:9001', chatId: '501', edited: false, text: 'Не работает ЛИС',
      sender: { userId: '501', name: 'Анна Петрова', username: 'anna_p' },
    });
  });

  it('/start — это начало диалога, а не обращение', () => {
    const update = { update_id: 9002, message: { message_id: 8, chat: tgChat, from: tgFrom, text: '/start promo' } };
    expect(parseTelegramBotUpdate(update)).toMatchObject({ kind: 'start', key: 'u:9002', chatId: '501' });
  });

  it('фото, файл и голосовое без текста не теряются: подпись и пометка вложения', () => {
    const photo = { update_id: 1, message: { chat: tgChat, from: tgFrom, photo: [{ file_id: 'a' }], caption: 'Ошибка на экране' } };
    const doc = { update_id: 2, message: { chat: tgChat, from: tgFrom, document: { file_name: 'акт.pdf' } } };
    const voice = { update_id: 3, message: { chat: tgChat, from: tgFrom, voice: { duration: 4 } } };
    expect(parseTelegramBotUpdate(photo)).toMatchObject({ kind: 'message', text: '[Фото] Ошибка на экране' });
    expect(parseTelegramBotUpdate(doc)).toMatchObject({ kind: 'message', text: '[Файл: акт.pdf]' });
    expect(parseTelegramBotUpdate(voice)).toMatchObject({ kind: 'message', text: '[Голосовое сообщение]' });
  });

  it('правка сообщения помечается и не сливается с исходным', () => {
    const update = { update_id: 9003, edited_message: { chat: tgChat, from: tgFrom, text: 'Исправил текст' } };
    expect(parseTelegramBotUpdate(update)).toMatchObject({ kind: 'message', edited: true, key: 'u:9003', text: 'Исправил текст' });
  });

  it('группы, боты, колбэки и мусор пропускаются', () => {
    expect(parseTelegramBotUpdate({ update_id: 4, message: { chat: { id: -100, type: 'group' }, from: tgFrom, text: 'hi' } })).toBeNull();
    expect(parseTelegramBotUpdate({ update_id: 5, message: { chat: tgChat, from: { ...tgFrom, is_bot: true }, text: 'hi' } })).toBeNull();
    expect(parseTelegramBotUpdate({ update_id: 6, callback_query: { id: 'x' } })).toBeNull();
    expect(parseTelegramBotUpdate({ message: { chat: tgChat, from: tgFrom, text: 'без update_id' } })).toBeNull();
    expect(parseTelegramBotUpdate(null)).toBeNull();
    expect(parseTelegramBotUpdate('строка')).toBeNull();
  });

  it('нулевой символ вычищается: иначе база отвергнет запись, и платформа будет повторять доставку бесконечно', () => {
    const update = { update_id: 8, message: { chat: tgChat, from: { ...tgFrom, first_name: 'Ан\u0000на' }, text: 'при\u0000вет' } };
    expect(parseTelegramBotUpdate(update)).toMatchObject({ text: 'привет', sender: { name: 'Анна Петрова' } });
  });

  it('длинное имя обрезается до разумного', () => {
    const update = { update_id: 9, message: { chat: tgChat, from: { id: 1, is_bot: false, first_name: 'Я'.repeat(500) }, text: 'ok' } };
    const parsed = parseTelegramBotUpdate(update);
    expect(parsed?.kind === 'message' && parsed.sender.name.length).toBe(200);
  });

  it('без имени и ника отправитель всё равно опознаётся по id', () => {
    const update = { update_id: 7, message: { chat: tgChat, from: { id: 501, is_bot: false }, text: 'ok' } };
    expect(parseTelegramBotUpdate(update)).toMatchObject({ sender: { userId: '501', name: 'Пользователь Telegram' } });
  });
});

const maxSender = { user_id: 700, first_name: 'Иван', last_name: 'Сидоров', username: 'ivan_s', is_bot: false, name: 'старое поле' };
const maxRecipient = { chat_id: 9900, chat_type: 'dialog', user_id: 1 };

describe('parseMaxBotUpdate', () => {
  it('message_created в диалоге — сообщение, ответ уходит пользователю по user_id', () => {
    const update = { update_type: 'message_created', timestamp: 1700, message: { sender: maxSender, recipient: maxRecipient, timestamp: 1700, body: { mid: 'mid.1', seq: 1, text: 'Нет связи' } } };
    expect(parseMaxBotUpdate(update)).toEqual({
      kind: 'message', key: 'm:mid.1', chatId: '700', edited: false, text: 'Нет связи',
      sender: { userId: '700', name: 'Иван Сидоров', username: 'ivan_s' },
    });
  });

  it('вложения без текста описываются словами, а не выбрасываются', () => {
    const update = { update_type: 'message_created', timestamp: 1, message: { sender: maxSender, recipient: maxRecipient, body: { mid: 'mid.2', seq: 2, text: null, attachments: [{ type: 'image' }, { type: 'file', filename: 'скрин.png' }] } } };
    expect(parseMaxBotUpdate(update)).toMatchObject({ text: '[Фото] [Файл: скрин.png]' });
  });

  it('bot_started — начало диалога', () => {
    const update = { update_type: 'bot_started', timestamp: 1800, chat_id: 9900, user: maxSender };
    expect(parseMaxBotUpdate(update)).toMatchObject({ kind: 'start', key: 's:700:1800', chatId: '700', sender: { userId: '700' } });
  });

  it('message_edited получает свой ключ: правка не путается с исходным сообщением', () => {
    const update = { update_type: 'message_edited', timestamp: 1900, message: { sender: maxSender, recipient: maxRecipient, body: { mid: 'mid.1', seq: 3, text: 'Нет связи с 9 утра' } } };
    expect(parseMaxBotUpdate(update)).toMatchObject({ kind: 'message', edited: true, key: 'e:mid.1:1900' });
  });

  it('групповые чаты, боты и прочие события пропускаются', () => {
    const group = { update_type: 'message_created', timestamp: 1, message: { sender: maxSender, recipient: { ...maxRecipient, chat_type: 'chat' }, body: { mid: 'x', seq: 1, text: 'hi' } } };
    const bot = { update_type: 'message_created', timestamp: 1, message: { sender: { ...maxSender, is_bot: true }, recipient: maxRecipient, body: { mid: 'y', seq: 1, text: 'hi' } } };
    expect(parseMaxBotUpdate(group)).toBeNull();
    expect(parseMaxBotUpdate(bot)).toBeNull();
    expect(parseMaxBotUpdate({ update_type: 'dialog_muted', timestamp: 1, chat_id: 1, user: maxSender })).toBeNull();
    expect(parseMaxBotUpdate({ update_type: 'message_created', timestamp: 1 })).toBeNull();
    expect(parseMaxBotUpdate(undefined)).toBeNull();
  });
});

const wz = (patch: Record<string, unknown> = {}) => ({
  messageId: 'm-1', channelId: 'ch-a', chatType: 'whatsapp', chatId: '79991234567', dateTime: '2026-10-11T10:00:00.000Z',
  type: 'text', isEcho: false, status: 'inbound', contact: { name: 'Ольга' }, text: 'Добрый день', ...patch,
});

describe('parseWazzupWebhook', () => {
  it('пачка сообщений: каждое со своим ключом, номер клиента — и адрес ответа, и id; номер канала — чтобы ответить с того же номера', () => {
    const updates = parseWazzupWebhook({ messages: [wz(), wz({ messageId: 'm-2', text: 'Ещё вопрос' })] });
    expect(updates).toEqual([
      { kind: 'message', key: 'w:m-1', chatId: '79991234567', via: 'ch-a', edited: false, text: 'Добрый день',
        sender: { userId: '79991234567', name: 'Ольга', phone: '+79991234567' } },
      { kind: 'message', key: 'w:m-2', chatId: '79991234567', via: 'ch-a', edited: false, text: 'Ещё вопрос',
        sender: { userId: '79991234567', name: 'Ольга', phone: '+79991234567' } },
    ]);
  });

  it('наши же исходящие (эхо), удалённые, не WhatsApp и статусы — пропускаются', () => {
    expect(parseWazzupWebhook({ messages: [wz({ isEcho: true })] })).toEqual([]);
    // Эхо строкой и статус нашего же ответа без признака эха — тоже не обращение:
    // иначе автоответ сценария ответил бы сам себе и зациклился.
    expect(parseWazzupWebhook({ messages: [wz({ isEcho: 'true' })] })).toEqual([]);
    expect(parseWazzupWebhook({ messages: [wz({ isEcho: undefined, status: 'sent' })] })).toEqual([]);
    expect(parseWazzupWebhook({ messages: [wz({ isEcho: undefined, status: 'delivered' })] })).toEqual([]);
    expect(parseWazzupWebhook({ messages: [wz({ isDeleted: true })] })).toEqual([]);
    expect(parseWazzupWebhook({ messages: [wz({ chatType: 'telegram' })] })).toEqual([]);
    expect(parseWazzupWebhook({ statuses: [{ messageId: 'm-1', status: 'read' }] })).toEqual([]);
    expect(parseWazzupWebhook({ test: true })).toEqual([]);
    expect(parseWazzupWebhook(null)).toEqual([]);
  });

  it('вложение: пометка и ссылка на файл, текст-подпись сохраняется', () => {
    const [photo] = parseWazzupWebhook({ messages: [wz({ type: 'image', text: 'Экран с ошибкой', contentUri: 'https://store.wazzup24.com/a.jpg' })] });
    expect(photo).toMatchObject({ text: '[Фото] Экран с ошибкой\nhttps://store.wazzup24.com/a.jpg' });
    const [voice] = parseWazzupWebhook({ messages: [wz({ type: 'audio', text: undefined, contentUri: 'https://store.wazzup24.com/v.ogg' })] });
    expect(voice).toMatchObject({ text: '[Аудио]\nhttps://store.wazzup24.com/v.ogg' });
  });

  it('правка помечается и получает свой ключ', () => {
    const [edited] = parseWazzupWebhook({ messages: [wz({ isEdited: true, dateTime: '2026-10-11T10:05:00.000Z' })] });
    expect(edited).toMatchObject({ edited: true, key: 'we:m-1:2026-10-11T10:05:00.000Z' });
  });

  it('без имени контакта подписывается номером; номер — только цифры', () => {
    const [noName] = parseWazzupWebhook({ messages: [wz({ contact: undefined })] });
    expect(noName).toMatchObject({ sender: { name: '+79991234567' } });
    expect(parseWazzupWebhook({ messages: [wz({ chatId: '+7 (999) 123' })] })).toEqual([]);
  });
});

describe('устойчивость разбора к странным данным', () => {
  it('тип вложения из чужого поля не достаёт свойства объекта', () => {
    const [weird] = parseWazzupWebhook({ messages: [wz({ type: 'constructor', text: 'x' })] });
    expect(weird).toMatchObject({ text: '[Вложение] x' });
    const max = parseMaxBotUpdate({ update_type: 'message_created', timestamp: 1, message: { sender: maxSender, recipient: maxRecipient, body: { mid: 'q', seq: 1, text: null, attachments: [{ type: '__proto__' }] } } });
    expect(max).toMatchObject({ text: '[Вложение]' });
  });

  it('обрезка длинного имени не разрезает эмодзи: половинка символа ломает запись в базу', () => {
    const update = { update_id: 10, message: { chat: tgChat, from: { id: 1, is_bot: false, first_name: `${'я'.repeat(199)}😀` }, text: 'ok' } };
    const parsed = parseTelegramBotUpdate(update);
    const nameValue = parsed?.kind === 'message' ? parsed.sender.name : '';
    expect(nameValue).toBe('я'.repeat(199));
    expect(/[\uD800-\uDBFF]$/.test(nameValue)).toBe(false);
  });
});

describe('файлы клиентов — откуда их скачать', () => {
  it('Telegram: самое крупное фото, документ с именем и размером, голосовое', () => {
    const update = {
      update_id: 900,
      message: {
        message_id: 1, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Ира' }, caption: 'Скрин ошибки',
        photo: [{ file_id: 'small', width: 90, file_size: 1000 }, { file_id: 'big', width: 1280, file_size: 90000 }],
      },
    };
    const parsed = parseTelegramBotUpdate(update);
    expect(parsed).toMatchObject({ kind: 'message', text: '[Фото] Скрин ошибки',
      files: [{ kind: 'photo', ref: 'big', size: 90000 }] });
    const doc = parseTelegramBotUpdate({ update_id: 901, message: { message_id: 2, chat: { id: 5, type: 'private' }, from: { id: 5 },
      document: { file_id: 'doc1', file_name: 'акт.pdf', file_size: 2048, mime_type: 'application/pdf' } } });
    expect(doc).toMatchObject({ files: [{ kind: 'file', ref: 'doc1', name: 'акт.pdf', size: 2048, mime: 'application/pdf' }] });
    const voice = parseTelegramBotUpdate({ update_id: 902, message: { message_id: 3, chat: { id: 5, type: 'private' }, from: { id: 5 },
      voice: { file_id: 'v1', file_size: 512, mime_type: 'audio/ogg' } } });
    expect(voice).toMatchObject({ files: [{ kind: 'voice', ref: 'v1' }] });
  });

  it('MAX: ссылка из вложения, имя файла', () => {
    const parsed = parseMaxBotUpdate({
      update_type: 'message_created', timestamp: 1,
      message: { recipient: { chat_type: 'dialog' }, sender: { user_id: 77, first_name: 'Олег' }, body: { mid: 'm1', text: 'Вот',
        attachments: [{ type: 'image', payload: { url: 'https://i.max.ru/a.jpg' } },
          { type: 'file', filename: 'счёт.xlsx', size: 4000, payload: { url: 'https://files.max.ru/b' } }] } },
    });
    expect(parsed).toMatchObject({ files: [
      { kind: 'photo', ref: 'https://i.max.ru/a.jpg' },
      { kind: 'file', ref: 'https://files.max.ru/b', name: 'счёт.xlsx', size: 4000 },
    ] });
  });

  it('WhatsApp (Wazzup): ссылка на файл; ссылка не на https — не скачиваем', () => {
    const [ok] = parseWazzupWebhook({ messages: [{ messageId: 'w1', chatId: '79990001122', chatType: 'whatsapp', status: 'inbound',
      type: 'image', contentUri: 'https://store.wazzup24.com/x.jpg', text: '' }] });
    expect(ok).toMatchObject({ files: [{ kind: 'photo', ref: 'https://store.wazzup24.com/x.jpg' }] });
    const [bad] = parseWazzupWebhook({ messages: [{ messageId: 'w2', chatId: '79990001122', chatType: 'whatsapp', status: 'inbound',
      type: 'document', contentUri: 'file:///etc/passwd' }] });
    expect(bad?.kind === 'message' ? bad.files ?? [] : []).toEqual([]);
  });

  it('стикер, контакт, геопозиция — не файлы', () => {
    const parsed = parseTelegramBotUpdate({ update_id: 903, message: { message_id: 4, chat: { id: 5, type: 'private' }, from: { id: 5 },
      sticker: { file_id: 's1', emoji: '👍' } } });
    expect(parsed?.kind === 'message' ? parsed.files ?? [] : null).toEqual([]);
  });
});
