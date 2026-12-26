// @vitest-environment happy-dom
// Вид «Люди» в почте (GitLab #176).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { MailMessageDetail, MailPerson } from '../api';

const mocks = vi.hoisted(() => ({ people: vi.fn(), personFeed: vi.fn() }));
vi.mock('../api', () => ({ api: { mail: mocks } }));
import MailPeopleView from './MailPeopleView.vue';

let app: App; let host: HTMLDivElement; const opened: number[] = []; const contacts: number[] = [];
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const person = (over: Partial<MailPerson> = {}): MailPerson => ({
  key: 'contact:9', name: 'Иван Клиентов', email: 'ivan@client.ru', contactId: 9, lastSubject: 'Договор', lastPreview: 'текст',
  lastDate: '2026-11-20T10:00:00.000Z', lastDirection: 'in', unread: 2, total: 5, ...over,
});
const message = (id: number, over: Partial<MailMessageDetail> = {}): MailMessageDetail => ({
  id, folder: 'inbox', direction: 'in', from: { name: 'Иван Клиентов', email: 'ivan@client.ru' }, to: [], subject: 'КП', preview: '',
  date: `2026-11-1${id}T10:00:00+03:00`, unread: false, starred: false, hasAttachments: false, isClient: true, contactId: 9, contactName: null,
  labelIds: [], mailboxEmail: null, bodyText: '', bodyHtml: null, cc: [], attachments: [], threadId: `t${id}`, brand: null,
  chat: { own: `текст ${id}`, hidden: '', chat: true }, ...over,
});
async function mount(): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(MailPeopleView, { onOpenMessage: (id: number) => opened.push(id), onOpenContact: (id: number) => contacts.push(id) }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); opened.length = 0; contacts.length = 0; vi.resetAllMocks(); });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);
const all = (sel: string): Element[] => [...host.querySelectorAll(sel)];

describe('вид «Люди»', () => {
  it('у собеседника одна строка с последней темой и числом непрочитанных', async () => {
    mocks.people.mockResolvedValue([person(), person({ key: 'addr:info@client.ru', name: 'ООО Ромашка', email: 'info@client.ru', contactId: null, unread: 0 })]);
    await mount();
    expect(all('[data-test^="person-contact:"], [data-test^="person-addr:"]')).toHaveLength(2);
    const row = q('[data-test="person-contact:9"]')!;
    expect(row.textContent).toContain('Иван Клиентов');
    expect(row.textContent).toContain('Договор');
    expect(row.querySelector('[data-test="person-unread"]')!.textContent).toBe('2');
    expect(q('[data-test="person-addr:info@client.ru"] [data-test="person-unread"]')).toBeNull();
  });

  it('открывает все письма по порядку; тема показана там, где сменилась; письмо ведёт в исходную переписку', async () => {
    mocks.people.mockResolvedValue([person()]);
    mocks.personFeed.mockResolvedValue([
      message(1, { subject: 'КП' }), message(2, { subject: 'Re: КП', direction: 'out' }), message(3, { subject: 'Счёт' }),
      message(4, { subject: 'Счёт', chat: { own: '', hidden: '', chat: false } }),
    ]);
    await mount();
    q<HTMLButtonElement>('[data-test="person-contact:9"]')!.click(); await flush();
    expect(mocks.personFeed).toHaveBeenCalledWith('contact:9');
    expect(all('[data-test^="chat-bubble-"]').map((n) => n.getAttribute('data-test'))).toEqual(['chat-bubble-1', 'chat-bubble-2', 'chat-bubble-3']);
    expect(all('[data-test="person-subject"]').map((n) => n.textContent!.trim())).toEqual(['КП', 'Счёт']);
    q<HTMLButtonElement>('[data-test="chat-bubble-3"] [data-test="chat-original"]')!.click();
    q<HTMLButtonElement>('[data-test="person-card-4"]')!.click();
    expect(opened).toEqual([3, 4]);
    q<HTMLButtonElement>('[data-test="person-contact"]')!.click();
    expect(contacts).toEqual([9]);
  });

  it('ответ по прежнему собеседнику не попадает в ленту нового', async () => {
    mocks.people.mockResolvedValue([person(), person({ key: 'addr:b@x.ru', name: 'Борис', email: 'b@x.ru', contactId: null })]);
    let resolveFirst: (v: MailMessageDetail[]) => void = () => {};
    mocks.personFeed.mockReturnValueOnce(new Promise((r) => { resolveFirst = r; })).mockResolvedValueOnce([message(7)]);
    await mount();
    q<HTMLButtonElement>('[data-test="person-contact:9"]')!.click(); await nextTick();
    q<HTMLButtonElement>('[data-test="person-addr:b@x.ru"]')!.click(); await flush();
    resolveFirst([message(1)]); await flush();
    expect(all('[data-test^="chat-bubble-"]').map((n) => n.getAttribute('data-test'))).toEqual(['chat-bubble-7']);
  });

  it('пустой список и ошибка загрузки сказаны словами', async () => {
    mocks.people.mockResolvedValue([]);
    await mount();
    expect(q('[data-test="people-empty"]')!.textContent).toContain('Рассылки и уведомления сюда не попадают');
    app.unmount(); host.remove();
    mocks.people.mockRejectedValue(new Error('Нет связи с сервером'));
    await mount();
    expect(q('[role="alert"]')!.textContent).toContain('Нет связи с сервером');
  });
});
