import { simpleParser } from 'mailparser';
import { describe, expect, it } from 'vitest';
import { listIdOf } from './imap-message.js';
import { listUnsubscribeOf, parseListUnsubscribe } from './list-unsubscribe.js';

// Все адреса выдуманы (домены .example / .test).

const letter = (headers: string[]): string => [
  'From: Promo <news@promo.example>',
  'To: reader@inbox.example',
  'Subject: Weekly digest',
  'Message-ID: <digest-1@promo.example>',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  ...headers,
  '',
  '<p>digest</p>',
  '',
].join('\r\n');

describe('List-Unsubscribe: разбор письма', () => {
  it('ссылка отписки есть, List-Id пуст — заголовок всё равно разобран', async () => {
    const parsed = await simpleParser(letter([
      'List-Unsubscribe: <https://promo.example/u/abc123?m=42>',
    ]));
    expect(listIdOf(parsed.headers as Map<string, unknown>)).toBeNull();
    const headers = listUnsubscribeOf(parsed);
    expect(headers).toEqual({ unsubscribe: '<https://promo.example/u/abc123?m=42>', post: null });
    expect(parseListUnsubscribe(headers?.unsubscribe, headers?.post)).toEqual({
      http: ['https://promo.example/u/abc123?m=42'], mailto: [], oneClick: false,
    });
  });

  it('несколько адресов с переносом строки и One-Click: все ссылки сохранены', async () => {
    const parsed = await simpleParser(letter([
      'List-Unsubscribe: <mailto:unsub-77@bounce.promo.example?subject=unsubscribe>,',
      ' <https://promo.example/unsubscribe/one>, <http://legacy.promo.example/out?id=7>',
      'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    ]));
    const headers = listUnsubscribeOf(parsed);
    expect(headers?.post).toBe('List-Unsubscribe=One-Click');
    expect(parseListUnsubscribe(headers?.unsubscribe, headers?.post)).toEqual({
      http: ['https://promo.example/unsubscribe/one', 'http://legacy.promo.example/out?id=7'],
      mailto: ['mailto:unsub-77@bounce.promo.example?subject=unsubscribe'],
      oneClick: true,
    });
  });

  it('заголовка нет — null', async () => {
    const parsed = await simpleParser(letter([]));
    expect(listUnsubscribeOf(parsed)).toBeNull();
  });

  it('сырых строк нет — берём то, что разобрал mailparser (ключ list)', () => {
    const headers = new Map<string, unknown>([['list', {
      unsubscribe: { url: 'https://promo.example/u/1', mail: 'stop@promo.example' },
      'unsubscribe-post': { name: 'List-Unsubscribe=One-Click' },
    }]]);
    expect(listUnsubscribeOf({ headers })).toEqual({
      unsubscribe: '<https://promo.example/u/1>, <mailto:stop@promo.example>', post: 'List-Unsubscribe=One-Click',
    });
    expect(listUnsubscribeOf({ headers: new Map() })).toBeNull();
    // У письма без заголовков mailparser отдаёт headerLines = false.
    expect(listUnsubscribeOf({ headerLines: false as unknown as [], headers: new Map() })).toBeNull();
  });
});

describe('parseListUnsubscribe: способы отписки для агента', () => {
  it('пусто и мусор — null', () => {
    expect(parseListUnsubscribe(null)).toBeNull();
    expect(parseListUnsubscribe('   ')).toBeNull();
    expect(parseListUnsubscribe('<>')).toBeNull();
    expect(parseListUnsubscribe('напишите нам')).toBeNull();
  });

  it('чужие схемы отбрасываются: адрес прислал посторонний', () => {
    expect(parseListUnsubscribe('<javascript:alert(1)>, <file:///etc/passwd>')).toBeNull();
    expect(parseListUnsubscribe('<ftp://promo.example/x>, <https://promo.example/u>')).toEqual({
      http: ['https://promo.example/u'], mailto: [], oneClick: false,
    });
  });

  it('пробелы внутри скобок — след переноса строки; повторы убираются', () => {
    expect(parseListUnsubscribe('<https://promo.example/u/ab\r\n cd>, <https://promo.example/u/abcd>')).toEqual({
      http: ['https://promo.example/u/abcd'], mailto: [], oneClick: false,
    });
  });

  it('без угловых скобок — адреса через запятую', () => {
    expect(parseListUnsubscribe('https://promo.example/u/9, mailto:stop@promo.example')).toEqual({
      http: ['https://promo.example/u/9'], mailto: ['mailto:stop@promo.example'], oneClick: false,
    });
  });

  it('One-Click только с https-ссылкой (RFC 8058)', () => {
    const post = 'List-Unsubscribe=One-Click';
    expect(parseListUnsubscribe('<https://promo.example/u>', post)?.oneClick).toBe(true);
    expect(parseListUnsubscribe('<http://promo.example/u>', post)?.oneClick).toBe(false);
    expect(parseListUnsubscribe('<mailto:stop@promo.example>', post)?.oneClick).toBe(false);
    expect(parseListUnsubscribe('<https://promo.example/u>', null)?.oneClick).toBe(false);
  });
});
