// @vitest-environment happy-dom
// «Следующий шаг» в шапке переписки (GitLab #177).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import type { MailMessageDetail } from '../api';

const mocks = vi.hoisted(() => ({ nextSteps: vi.fn(), convert: vi.fn(), users: vi.fn() }));
vi.mock('../api', () => ({ api: { users: mocks.users, mail: { nextSteps: mocks.nextSteps, convert: mocks.convert } } }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 5, name: 'Анна' }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import MailNextStep from './MailNextStep.vue';
import { toast } from '@/components/ui/sonner';

let app: App; let host: HTMLDivElement; const openedRecords: number[] = []; let created = 0;
// Перед запросом форма считает отпечаток команды в WebCrypto, и на загруженной машине он не успевает
// за четыре такта: запроса ещё нет, а проверка уже идёт. Поэтому flush сначала дожидается отпечатка.
const digest = crypto.subtle.digest.bind(crypto.subtle);
let digests: Promise<unknown>[] = [];
beforeEach(() => {
  digests = [];
  vi.spyOn(crypto.subtle, 'digest').mockImplementation((...args) => { const run = digest(...args); digests.push(run); return run; });
});
const flush = async (): Promise<void> => { await Promise.all(digests); for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const message = (id: number, direction: 'in' | 'out' = 'in'): MailMessageDetail => ({
  id, folder: 'inbox', direction, from: { name: 'Иван Клиентов', email: 'ivan@client.ru' }, to: [{ name: null, email: 'me@example.com' }],
  subject: 'Запрос КП', preview: '', date: '2026-11-20T10:00:00+03:00', unread: false, starred: false, hasAttachments: false, isClient: true,
  contactId: null, contactName: null, labelIds: [], mailboxEmail: 'me@example.com', bodyText: '', bodyHtml: null, cc: [], attachments: [], threadId: 't', brand: null,
});
async function mount(messages: MailMessageDetail[]): Promise<void> {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(MailNextStep, { messages, ownEmails: ['me@example.com'], onOpenRecord: (id: number) => openedRecords.push(id), onCreated: () => { created += 1; } }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); openedRecords.length = 0; created = 0; vi.resetAllMocks(); });
const q = <T extends Element>(sel: string): T | null => host.querySelector<T>(sel);
async function type(sel: string, value: string): Promise<void> { const el = q<HTMLInputElement>(sel)!; el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); await nextTick(); }

describe('«следующий шаг» в переписке', () => {
  it('после потери ответа повторяет команду по исходному письму даже при обновлении ветки и контакта', async () => {
    mocks.nextSteps.mockResolvedValue([]);
    mocks.users.mockResolvedValue([]);
    mocks.convert.mockRejectedValueOnce(new Error('Связь прервана'))
      .mockResolvedValue({ recordId: 77, title: 'Отправить КП' });
    const messages = reactive([message(1)]);
    await mount(messages);
    const toggle = q<HTMLButtonElement>('[data-test="next-step-toggle"]')!;
    const submit = async () => {
      q<HTMLFormElement>('#next-step-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await flush();
    };
    toggle.click(); await flush();
    await type('[data-test="next-step-title"]', 'Отправить КП');
    await submit();
    messages[0]!.from.email = 'changed@client.ru';
    messages.push({ ...message(2), from: { name: 'Борис', email: 'boris@client.ru' } });
    await flush(); await submit();
    const [first, retry] = mocks.convert.mock.calls;
    expect(first).toEqual([1, expect.objectContaining({ contactEmail: 'ivan@client.ru', requestKey: expect.any(String) })]);
    expect(retry).toEqual(first);
    expect(created).toBe(1);
    toggle.click(); await flush();
    await type('[data-test="next-step-title"]', 'Передать договор');
    await submit();
    expect(mocks.convert.mock.calls[2]).toEqual([2, expect.objectContaining({ contactEmail: 'boris@client.ru' })]);
  });

  it('после удаления исходного письма не подставляет другое для повтора', async () => {
    mocks.nextSteps.mockResolvedValue([]);
    mocks.users.mockResolvedValue([]);
    mocks.convert.mockRejectedValue(new Error('Связь прервана'));
    const messages = reactive([message(1)]);
    await mount(messages);
    const toggle = q<HTMLButtonElement>('[data-test="next-step-toggle"]')!;
    toggle.click(); await flush();
    await type('[data-test="next-step-title"]', 'Отправить КП');
    q<HTMLFormElement>('#next-step-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    messages.push(message(2)); await flush();
    messages.shift(); await flush();
    expect(q('#next-step-form')).toBeNull();
    expect(mocks.convert).toHaveBeenCalledTimes(1);
    toggle.click(); await flush();
    expect(q<HTMLInputElement>('[data-test="next-step-title"]')?.value).toBe('');
  });

  it('пока запись идёт, блокирует изменения и не закрывает форму другой переписки по старому ответу', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    mocks.nextSteps.mockResolvedValue([]);
    mocks.users.mockResolvedValue([]);
    mocks.convert.mockReturnValueOnce(pending.then(() => ({ recordId: 77, title: 'Отправить КП' })));
    const messages = reactive([message(1)]);
    await mount(messages);
    const toggle = q<HTMLButtonElement>('[data-test="next-step-toggle"]')!;
    toggle.click(); await flush();
    await type('[data-test="next-step-title"]', 'Отправить КП');
    q<HTMLFormElement>('#next-step-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush();
    expect(toggle.disabled).toBe(true);
    const controls = host.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('#next-step-form :is(input, select, button)');
    expect(controls.length).toBe(5);
    expect([...controls].every(control => control.disabled)).toBe(true);
    messages[0] = { ...message(2), threadId: 'other' };
    await flush();
    expect(toggle.disabled).toBe(false);
    toggle.click(); await flush();
    await type('[data-test="next-step-title"]', 'Согласовать договор');
    finish(); await flush();
    expect(q<HTMLInputElement>('[data-test="next-step-title"]')?.value).toBe('Согласовать договор');
    expect(created).toBe(0);
    expect(mocks.nextSteps).toHaveBeenCalledTimes(2);
    messages.push({ ...message(3), threadId: 'other' }); await flush();
    expect(q<HTMLInputElement>('[data-test="next-step-title"]')?.value).toBe('Согласовать договор');
  });

  it('три действия: что сделать, «Записать» — задача создана из последнего входящего письма со сроком и исполнителем', async () => {
    mocks.nextSteps.mockResolvedValueOnce([]).mockResolvedValueOnce([{ messageId: 1, recordId: 77, title: 'Отправить КП', dueAt: new Date(2026, 10, 27, 18).toISOString(), assigneeName: 'Анна' }]);
    mocks.users.mockResolvedValue([{ id: 5, name: 'Анна' }, { id: 6, name: 'Борис' }, { id: 7, name: 'Служебная', canBeAssignee: false }]);
    mocks.convert.mockResolvedValue({ recordId: 77, objectTypeKey: 'task', title: 'Отправить КП', contactId: 9, companyId: null, attachmentsCopied: 0 });
    await mount([message(1), message(2, 'out')]);
    expect(mocks.nextSteps).toHaveBeenCalledWith([1, 2]);

    q<HTMLButtonElement>('[data-test="next-step-toggle"]')!.click(); await flush();
    const save = q<HTMLButtonElement>('[data-test="next-step-save"]')!;
    expect(q<HTMLSelectElement>('[data-test="next-step-assignee"]')!.textContent).not.toContain('Служебная');
    expect(save.disabled).toBe(true);
    await type('[data-test="next-step-title"]', 'Отправить КП');
    expect(save.disabled).toBe(false);
    q<HTMLFormElement>('[data-test="next-step-form"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush();

    const [messageId, body] = mocks.convert.mock.calls[0]!;
    expect(messageId).toBe(1);
    expect(body).toMatchObject({ target: 'task', title: 'Отправить КП', nextStep: true, assigneeIds: [5], contactEmail: 'ivan@client.ru' });
    expect(new Date(body.dueAt).getHours()).toBe(18);
    expect(q('[data-test="next-step-form"]')).toBeNull();
    expect(created).toBe(1);
    // Отметка «ждёт» появилась и ведёт в задачу.
    const waiting = q<HTMLButtonElement>('[data-test="next-step-waiting-77"]')!;
    expect(waiting.textContent).toContain('ждёт: Отправить КП · Анна · до 27.11.2026');
    waiting.click();
    expect(openedRecords).toEqual([77]);
  });

  it('отказ сервера показан, форма с введённым текстом остаётся', async () => {
    mocks.nextSteps.mockResolvedValue([]);
    mocks.users.mockResolvedValue([]);
    mocks.convert.mockRejectedValue(new Error('Недостаточно прав: создавать задачи вам нельзя'));
    await mount([message(1)]);
    q<HTMLButtonElement>('[data-test="next-step-toggle"]')!.click(); await flush();
    await type('[data-test="next-step-title"]', 'Перезвонить');
    q<HTMLFormElement>('[data-test="next-step-form"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush();
    expect(toast.error).toHaveBeenCalledWith('Недостаточно прав: создавать задачи вам нельзя');
    expect(q<HTMLInputElement>('[data-test="next-step-title"]')!.value).toBe('Перезвонить');
    expect(created).toBe(0);
    const submit = () => q<HTMLFormElement>('[data-test="next-step-form"]')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    submit(); await flush();
    await type('[data-test="next-step-title"]', 'Выслать предложение');
    submit(); await flush();
    const keys = mocks.convert.mock.calls.map(([, body]) => body.requestKey);
    expect(keys[0]).toMatch(/^form-/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toMatch(/^form-/);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('сбой загрузки отметок чтение не ломает: кнопка шага на месте', async () => {
    mocks.nextSteps.mockRejectedValue(new Error('сеть'));
    await mount([message(1)]);
    expect(q('[data-test="next-step-toggle"]')).not.toBeNull();
    expect(host.querySelector('[data-test^="next-step-waiting"]')).toBeNull();
  });
});
