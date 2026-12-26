// @vitest-environment happy-dom
// Быстрый ответ и заметка для команды внизу переписки (GitLab #178).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { MailMessageDetail } from '../api';

const mocks = vi.hoisted(() => ({ sendWithHold: vi.fn(), req: vi.fn() }));
vi.mock('./undo-send', () => ({ sendWithHold: mocks.sendWithHold }));
vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import MailQuickReply from './MailQuickReply.vue';
import { toast } from '@/components/ui/sonner';

let app: App; let host: HTMLDivElement; let sent = 0; const full: number[] = [];
const addNote = vi.fn();
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const message = (over: Partial<MailMessageDetail> = {}): MailMessageDetail => ({
  id: 7, folder: 'inbox', direction: 'in', from: { name: 'Иван Клиентов', email: 'ivan@client.ru' }, to: [{ name: null, email: 'sales@example.com' }],
  subject: 'Запрос КП', preview: '', date: '2026-11-20T10:00:00+03:00', unread: false, starred: false, hasAttachments: false, isClient: true,
  contactId: null, contactName: null, labelIds: [], mailboxEmail: 'sales@example.com', bodyText: 'Пришлите КП', bodyHtml: null, cc: [], attachments: [], threadId: 't', brand: null, ...over,
});
async function mount(messages: MailMessageDetail[] = [message()]): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(MailQuickReply, {
    messages, accounts: [{ id: 4, email: 'sales@example.com' }], ownEmails: ['me@example.com'], signature: 'С уважением,\nАнна', undoSeconds: 15,
    hooks: { refresh: () => undefined, reopen: () => undefined }, addNote,
    onSent: () => { sent += 1; }, onFull: (m: MailMessageDetail) => full.push(m.id),
  }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); localStorage.clear(); sent = 0; full.length = 0; vi.resetAllMocks(); });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);
async function type(value: string): Promise<void> {
  const el = q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!;
  el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); await flush();
}
const submit = async (): Promise<void> => { q<HTMLFormElement>('[data-test="quick-reply"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush(); };

describe('быстрый ответ внизу переписки', () => {
  it('ответ уходит в ту же цепочку с задержкой отправки; после отправки поле пустеет', async () => {
    mocks.sendWithHold.mockResolvedValue(true);
    await mount();
    expect(q('[data-test="quick-reply-to"]')!.textContent).toContain('Иван Клиентов');
    expect(q<HTMLButtonElement>('[data-test="quick-reply-send"]')!.disabled).toBe(true);
    await type('Высылаю во вложении.');
    await submit();
    const [body, seconds] = mocks.sendWithHold.mock.calls[0]!;
    expect(body).toMatchObject({ to: 'ivan@client.ru', subject: 'Re: Запрос КП', inReplyTo: 7, accountId: 4 });
    expect(body.html).toContain('<p>Высылаю во вложении.</p>');
    expect(body.html).toContain('С уважением,<br>Анна');
    expect(seconds).toBe(15);
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('');
    expect(sent).toBe(1);
  });

  it('письмо не встало в очередь — текст остаётся в поле', async () => {
    mocks.sendWithHold.mockResolvedValue(false);
    await mount();
    await type('Высылаю.');
    await submit();
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('Высылаю.');
    expect(sent).toBe(0);
  });

  it('«/» открывает шаблоны; выбранный шаблон встаёт в поле', async () => {
    mocks.req.mockResolvedValue([{ id: 1, name: 'Счёт отправлен', body: 'Счёт во вложении.' }, { id: 2, name: 'Спасибо', body: 'Спасибо за обращение!' }]);
    await mount();
    await type('/сч');
    expect(mocks.req).toHaveBeenCalledWith('/api/mail/reply-templates');
    expect(host.querySelectorAll('[data-test^="quick-reply-template-"]')).toHaveLength(1);
    q<HTMLButtonElement>('[data-test="quick-reply-template-1"]')!.click(); await flush();
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('Счёт во вложении.');
    expect(q('[data-test="quick-reply-templates"]')).toBeNull();
  });

  it('заметка для команды сохраняется и клиенту не отправляется', async () => {
    addNote.mockResolvedValue(true);
    await mount();
    const toggle = q<HTMLInputElement>('[data-test="quick-reply-note"]')!;
    toggle.checked = true; toggle.dispatchEvent(new Event('change', { bubbles: true })); await flush();
    expect(q('[data-test="quick-reply-note-hint"]')!.textContent).toContain('клиенту не уйдёт');
    expect(q('[data-test="quick-reply-send"]')!.textContent!.trim()).toBe('Сохранить заметку');
    await type('Клиент ждёт счёт до пятницы');
    await submit();
    expect(addNote).toHaveBeenCalledWith('Клиент ждёт счёт до пятницы');
    expect(mocks.sendWithHold).not.toHaveBeenCalled();
    // Режим сбрасывается: следующий текст по умолчанию — ответ клиенту.
    expect(q('[data-test="quick-reply-send"]')!.textContent!.trim()).toBe('Ответить');
  });

  it('в переписке без внешнего адресата ответить нельзя, но открыт полный ответ', async () => {
    await mount([message({ from: { name: 'Я', email: 'me@example.com' } })]);
    await type('Ок');
    await submit();
    expect(mocks.sendWithHold).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('нет внешнего адресата'));
    q<HTMLButtonElement>('[data-test="quick-reply-full"]')!.click();
    expect(full).toEqual([7]);
  });
});

describe('быстрый ответ при задержке сервера', () => {
  it('сохраняет правки в поле во время отправки и отклоняет повтор', async () => {
    let finish!: (ok: boolean) => void;
    mocks.sendWithHold.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    await type('Первый текст');
    await submit();
    await type('Следующий текст');
    await submit();
    expect(mocks.sendWithHold).toHaveBeenCalledTimes(1);
    finish(true);
    await flush();
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('Следующий текст');
  });
  it('не переносит внутреннюю заметку клиенту', async () => {
    await mount();
    await type('Ответ');
    const toggle = q<HTMLInputElement>('[data-test="quick-reply-note"]')!;
    toggle.click(); await flush();
    await type('Внутренняя заметка');
    toggle.click(); await flush();
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('Ответ');
    toggle.click(); await flush();
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('Внутренняя заметка');
  });

  it('сохраняет черновик ответа в localStorage и восстанавливает при возврате в переписку', async () => {
    await mount([message({ threadId: 'thread-persist' })]);
    await type('Черновик для клиента');
    app.unmount(); host.remove();
    await mount([message({ threadId: 'thread-persist' })]);
    expect(q<HTMLTextAreaElement>('[data-test="quick-reply-text"]')!.value).toBe('Черновик для клиента');
  });
});
