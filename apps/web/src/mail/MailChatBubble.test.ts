// @vitest-environment happy-dom
// Письмо как сообщение чата (GitLab #175).
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { MailMessageDetail } from '../api';
import MailChatBubble from './MailChatBubble.vue';

let app: App; let host: HTMLDivElement; let originals = 0;
const message = (over: Partial<MailMessageDetail> = {}): MailMessageDetail => ({
  id: 7, folder: 'inbox', direction: 'in', from: { name: 'Иван Клиентов', email: 'ivan@x.ru' }, to: [], subject: 'Счёт', preview: '',
  date: '2026-11-20T10:00:00+03:00', unread: false, starred: false, hasAttachments: false, isClient: true, contactId: null, contactName: null,
  labelIds: [], mailboxEmail: null, bodyText: '', bodyHtml: null, cc: [], attachments: [], threadId: 't', brand: null,
  chat: { own: 'Оплатим в пятницу.', hidden: '> Высылаю счёт', chat: true }, ...over,
});
async function mount(m: MailMessageDetail): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(MailChatBubble, { message: m, onOriginal: () => { originals += 1; } }) });
  app.mount(host); await nextTick();
}
afterEach(() => { app?.unmount(); host?.remove(); originals = 0; });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);

describe('пузырь письма', () => {
  it('показывает только новый текст; цитата раскрывается по нажатию и ничего не теряет', async () => {
    await mount(message());
    expect(q('[data-test="chat-own"]')!.textContent).toBe('Оплатим в пятницу.');
    expect(q('[data-test="chat-quote"]')).toBeNull();
    const toggle = q<HTMLButtonElement>('[data-test="chat-quote-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click(); await nextTick();
    expect(q('[data-test="chat-quote"]')!.textContent).toBe('> Высылаю счёт');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('входящее слева с именем отправителя, наше — справа с подписью «Вы»', async () => {
    await mount(message());
    expect(q('article')!.className).toContain('justify-start');
    expect(host.textContent).toContain('Иван Клиентов');
    app.unmount(); host.remove();
    await mount(message({ direction: 'out' }));
    expect(q('article')!.className).toContain('justify-end');
    expect(host.textContent).toContain('Вы');
  });

  it('«Оригинал» есть всегда, кнопки цитаты нет, когда скрывать нечего', async () => {
    await mount(message({ chat: { own: 'Ок', hidden: '', chat: true }, hasAttachments: true }));
    expect(q('[data-test="chat-quote-toggle"]')).toBeNull();
    expect(host.textContent).toContain('вложения');
    q<HTMLButtonElement>('[data-test="chat-original"]')!.click();
    expect(originals).toBe(1);
  });

  it('очищает Outlook replmarker и [cid:image...] в новом тексте и цитате', async () => {
    await mount(message({
      chat: {
        own: 'replmarker\nПриняли в работу [cid:image001.png@01DB]',
        hidden: '> replmarker\n> [cid:image002.png@01DB]',
        chat: true,
      },
    }));
    expect(q('[data-test="chat-own"]')!.textContent).toBe('Приняли в работу');
    const toggle = q<HTMLButtonElement>('[data-test="chat-quote-toggle"]')!;
    toggle.click(); await nextTick();
    expect(q('[data-test="chat-quote"]')!.textContent).toBe('[вложение]');
  });
});
