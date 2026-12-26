import { describe, expect, it } from 'vitest';
import { detectSentFolder } from '../email/imap-sent.js';
import { parentCandidates } from '../email/imap-message.js';
import { folderCursor, FIRST_SYNC_CAP } from '../email/imap-cursor.js';

/**
 * #60721: письма, отправленные не из ERP (Outlook, телефон, веб-почта),
 * забираются из папки «Отправленные» сервера. Папку надо найти у любого
 * сервера: по метке \Sent (RFC 6154), а у тех, кто её не ставит, — по имени.
 */
describe('detectSentFolder', () => {
  const box = (path: string, specialUse?: string, flags: string[] = []) => ({ path, specialUse, flags: new Set(flags) });

  it('метка \\Sent важнее имени', () => {
    expect(detectSentFolder([box('INBOX', '\\Inbox'), box('Sent'), box('Отправленные', '\\Sent')])).toBe('Отправленные');
  });

  it('Exchange и Outlook: Sent Items', () => {
    expect(detectSentFolder([box('INBOX'), box('Sent Items'), box('Junk Email', '\\Junk')])).toBe('Sent Items');
  });

  it.each([
    ['INBOX.Sent'], ['INBOX/Sent'], ['Sent'], ['Sent Messages'], ['[Gmail]/Sent Mail'],
    ['Отправленные'], ['Отправленные элементы'], ['sent items'],
  ])('по имени без метки: %s', (path) => {
    expect(detectSentFolder([box('INBOX'), box('Drafts'), box(path)])).toBe(path);
  });

  it('похожие имена не путаем с «Отправленными»', () => {
    expect(detectSentFolder([box('INBOX'), box('Sentinel'), box('Unsent'), box('Consent forms')])).toBeNull();
  });

  it('пропускает \\Noselect и папки, занятые под «Входящие» и спам', () => {
    expect(detectSentFolder([box('Sent', undefined, ['\\Noselect']), box('INBOX.Sent')])).toBe('INBOX.Sent');
    expect(detectSentFolder([box('Sent', '\\Sent')], ['sent'])).toBeNull();
  });

  it('нет такой папки — null', () => {
    expect(detectSentFolder([box('INBOX'), box('Junk', '\\Junk')])).toBeNull();
  });
});

describe('parentCandidates', () => {
  it('In-Reply-To первым, затем References с конца, без повторов', () => {
    expect(parentCandidates('<b@x>', ['<root@x>', '<a@x>', '<b@x>'])).toEqual(['<b@x>', '<a@x>', '<root@x>']);
  });

  it('References строкой и без In-Reply-To', () => {
    expect(parentCandidates(undefined, '<root@x> <a@x>')).toEqual(['<a@x>', '<root@x>']);
  });

  it('нет заголовков — нет кандидатов', () => {
    expect(parentCandidates(undefined, undefined)).toEqual([]);
  });
});

describe('folderCursor — курсор дополнительной папки', () => {
  it('первый забор — только последние письма, не вся история', () => {
    expect(folderCursor({ lastUid: 0, uidValidity: null }, { uidNext: 1001, uidValidity: 5 })).toBe(1000 - FIRST_SYNC_CAP);
    expect(folderCursor({ lastUid: 0, uidValidity: null }, { uidNext: 3, uidValidity: 5 })).toBe(0);
  });

  it('сохранённый курсор продолжается, при смене UIDVALIDITY — заново', () => {
    expect(folderCursor({ lastUid: 700, uidValidity: 5 }, { uidNext: 1001, uidValidity: 5 })).toBe(700);
    expect(folderCursor({ lastUid: 700, uidValidity: 5 }, { uidNext: 1001, uidValidity: 6 })).toBe(1000 - FIRST_SYNC_CAP);
  });
});
