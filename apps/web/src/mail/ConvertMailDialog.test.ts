// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef, type App } from 'vue';
import type { MailMessageDetail } from '../api';
const { convert, authUser, toastError } = vi.hoisted(() => ({
  convert: vi.fn(),
  authUser: { value: { id: 1 } as { id: number; sections?: string[] | null } },
  toastError: vi.fn(),
}));
vi.mock('../api', () => ({ api: { mail: { convert }, users: vi.fn().mockResolvedValue([]) } }));
vi.mock('../auth', () => ({ currentUser: authUser }));
vi.mock('./use-mail', () => ({ useMail: () => ({ mailAccounts: { value: [] } }) }));
vi.mock('./use-mail-settings', () => ({ useMailSettings: () => ({ settings: { value: { email: 'me@own.test' } } }) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: toastError } }));
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const slot = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog: slot, DialogContent: slot, DialogFooter: slot, DialogHeader: slot, DialogTitle: slot, DialogDescription: slot };
});
import ConvertMailDialog from './ConvertMailDialog.vue';
let app: App | null = null;
let host: HTMLDivElement;
async function flush(): Promise<void> { for (let i = 0; i < 5; i++) { await Promise.resolve(); await nextTick(); } }
async function send(submit: HTMLButtonElement): Promise<void> {
  const calls = convert.mock.calls.length;
  submit.click();
  // WebCrypto вычисляет отпечаток команды асинхронно, вне очереди Vue.
  await vi.waitFor(() => expect(convert).toHaveBeenCalledTimes(calls + 1));
  await flush();
}
afterEach(() => { app?.unmount(); app = null; host?.remove(); authUser.value = { id: 1 }; vi.clearAllMocks(); });
describe('создание сделки из письма', () => {
  it('блокирует ввод и не переносит результат старого запроса в новый диалог', async () => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    convert.mockReturnValueOnce(pending.then(() => ({ recordId: 9, objectTypeKey: 'contract', title: 'Первый' })));
    const message = shallowRef({ id: 5, direction: 'in', from: { name: 'Клиент', email: 'client@gmail.com' },
      to: [], cc: [], subject: 'Первый', attachments: [] } as unknown as MailMessageDetail);
    const created = vi.fn(); const close = vi.fn();
    host = document.createElement('div'); document.body.append(host);
    app = createApp({ render: () => h(ConvertMailDialog, {
      open: true, target: 'contract', message: message.value, onCreated: created, 'onUpdate:open': close,
    }) });
    app.mount(host); await flush();
    const submit = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Создать договор'))!;
    await send(submit);
    expect(host.querySelector<HTMLInputElement>('#cm-title')!.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>('#cm-number')!.disabled).toBe(true);
    message.value = { ...message.value, id: 6, subject: 'Второй' };
    await flush();
    const title = host.querySelector<HTMLInputElement>('#cm-title')!;
    expect(title.disabled).toBe(false);
    expect(title.value).toBe('Второй');
    title.value = 'Новая редакция'; title.dispatchEvent(new Event('input', { bubbles: true })); await flush();
    let finishSecond!: () => void;
    const second = new Promise<void>(resolve => { finishSecond = resolve; });
    convert.mockReturnValueOnce(second.then(() => ({ recordId: 10, objectTypeKey: 'contract', title: 'Новая редакция' })));
    await send(submit);
    finish(); await flush();
    expect(title.value).toBe('Новая редакция');
    expect(title.disabled).toBe(true);
    expect(created).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    finishSecond(); await flush();
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ recordId: 10 }));
    expect(close).toHaveBeenCalledWith(false);
  });

  it('после потери ответа повторяет ту же команду, после успеха заводит новую', async () => {
    convert.mockRejectedValueOnce(new Error('Связь прервана'))
      .mockResolvedValue({ recordId: 9, objectTypeKey: 'contract', title: 'Запрос', attachmentsCopied: 0 });
    const message = { id: 5, direction: 'in', from: { name: 'Клиент', email: 'client@gmail.com' },
      to: [], cc: [], subject: 'Запрос', attachments: [] } as unknown as MailMessageDetail;
    host = document.createElement('div'); document.body.append(host);
    for (let attempt = 0; attempt < 3; attempt++) {
      app = createApp(ConvertMailDialog, { open: true, target: 'contract', message }); app.mount(host);
      await flush();
      const submit = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Создать договор'))!;
      await send(submit);
      app.unmount(); app = null;
    }
    const keys = convert.mock.calls.map(([, body]) => body.requestKey);
    expect(keys[0]).toMatch(/^form-/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toMatch(/^form-/);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('просит следующее действие и отправляет введённое значение в конвертацию', async () => {
    convert.mockResolvedValue({ recordId: 9, objectTypeKey: 'deal', title: 'Запрос', contactId: 2, companyId: null, attachmentsCopied: 0 });
    const message = { id: 5, direction: 'in', from: { name: 'Клиент', email: 'client@gmail.com' },
      to: [], cc: [], subject: 'Запрос', attachments: [] } as unknown as MailMessageDetail;
    host = document.createElement('div'); document.body.append(host);
    app = createApp(ConvertMailDialog, { open: true, target: 'deal', message }); app.mount(host);
    await flush();
    const submit = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Создать сделку'))!;
    expect(submit.disabled).toBe(true);
    submit.click(); await flush(); expect(convert).not.toHaveBeenCalled();
    const nextAction = host.querySelector<HTMLInputElement>('#cm-next-action')!;
    nextAction.value = '  Позвонить клиенту  '; nextAction.dispatchEvent(new Event('input', { bubbles: true }));
    await flush(); expect(submit.disabled).toBe(false);
    await send(submit);
    expect(convert).toHaveBeenCalledWith(5, expect.objectContaining({ target: 'deal', nextAction: 'Позвонить клиенту' }));
  });

  it('поддерживает конвертацию письма в «Задачу разработки» (dev_task) при доступе к разделу dev', async () => {
    authUser.value = { id: 1, sections: ['mail', 'dev'] };
    convert.mockResolvedValue({ recordId: 404, objectTypeKey: 'dev_task', title: 'Алерт Sentry 500', contactId: null, companyId: null, attachmentsCopied: 0 });
    const message = { id: 8, direction: 'in', from: { name: 'Sentry', email: 'alerts@sentry.io' },
      to: [], cc: [], subject: 'Алерт Sentry 500', attachments: [] } as unknown as MailMessageDetail;
    host = document.createElement('div'); document.body.append(host);
    app = createApp(ConvertMailDialog, { open: true, target: 'dev_task', message }); app.mount(host);
    await flush();

    expect(host.textContent).toContain('Создать задачу разработки из письма');
    expect(host.textContent).toContain('Разработка → Разбор');
    const submit = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Создать задачу разработки'))!;
    expect(submit.disabled).toBe(false);
    await send(submit);
    expect(convert).toHaveBeenCalledWith(8, expect.objectContaining({
      target: 'dev_task',
      title: 'Алерт Sentry 500',
      withContact: false,
    }));
  });

  it('скрывает вариант «Задача разработки» без доступа к разделу dev', async () => {
    authUser.value = { id: 1, sections: ['mail', 'ticket'] };
    const message = { id: 9, direction: 'in', from: { name: 'Клиент', email: 'client@gmail.com' },
      to: [], cc: [], subject: 'Вопрос', attachments: [] } as unknown as MailMessageDetail;
    host = document.createElement('div'); document.body.append(host);
    app = createApp(ConvertMailDialog, { open: true, target: 'dev_task', message }); app.mount(host);
    await flush();

    // Без доступа к dev целевой тип откатывается с dev_task на обычную задачу.
    expect(host.textContent).not.toContain('Создать задачу разработки из письма');
    expect(host.textContent).toContain('Создать задачу из письма');
  });

  it.each([
    { label: 'Задача', target: 'task', submitText: 'Создать задачу' },
    { label: 'Лид', target: 'lead', submitText: 'Создать лид' },
    { label: 'Обращение', target: 'ticket', submitText: 'Создать обращение' },
  ])('скрытое поле «Сумма» после переключения со сделки на «$label» не блокирует создание (#674)', async ({ label, target, submitText }) => {
    convert.mockResolvedValue({ recordId: 55, objectTypeKey: target, title: 'Запрос', contactId: 2, companyId: null, attachmentsCopied: 0 });
    const message = { id: 11, direction: 'in', from: { name: 'Клиент', email: 'client@gmail.com' },
      to: [], cc: [], subject: 'Запрос', attachments: [] } as unknown as MailMessageDetail;
    host = document.createElement('div'); document.body.append(host);
    app = createApp(ConvertMailDialog, { open: true, target: 'deal', message }); app.mount(host);
    await flush();

    // Вводим некорректную сумму в сделке и убеждаемся, что для сделки валидация срабатывает.
    const amount = host.querySelector<HTMLInputElement>('#cm-amount')!;
    amount.value = '100 руб.'; amount.dispatchEvent(new Event('input', { bubbles: true }));
    const nextAction = host.querySelector<HTMLInputElement>('#cm-next-action')!;
    nextAction.value = 'Позвонить'; nextAction.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    const dealSubmit = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Создать сделку'))!;
    dealSubmit.click();
    await flush();
    expect(toastError).toHaveBeenCalled();
    expect(convert).not.toHaveBeenCalled();
    toastError.mockClear();

    // Переключаем тип записи на задачу / лид / обращение — поле «Сумма» скрывается и не должно мешать.
    const targetTrigger = host.querySelector<HTMLButtonElement>('[data-test="convert-target-select"]')!;
    targetTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    const opt = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((o) => o.textContent?.trim() === label)!;
    opt.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }));
    opt.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    await flush();

    expect(host.querySelector('#cm-amount')).toBeNull();
    const submit = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(submitText))!;
    expect(submit.disabled).toBe(false);
    await send(submit);
    expect(toastError).not.toHaveBeenCalled();
    expect(convert).toHaveBeenCalledWith(11, expect.objectContaining({ target, amount: null }));
  });
});
