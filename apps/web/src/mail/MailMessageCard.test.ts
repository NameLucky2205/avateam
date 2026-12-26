// @vitest-environment happy-dom
import { createApp, h, nextTick, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import type { MailMessageDetail } from '../api';
import MailMessageCard from './MailMessageCard.vue';

const mocks = vi.hoisted(() => ({
  retrySend: vi.fn(), stopSend: vi.fn(), watchOutbox: vi.fn(), error: vi.fn(), success: vi.fn(),
}));
vi.mock('../api', () => ({ api: { mail: { retrySend: mocks.retrySend, stopSend: mocks.stopSend } } }));
vi.mock('./use-mail', () => ({ useMail: () => ({ watchOutbox: mocks.watchOutbox }) }));
vi.mock('./MailAddressContact.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: mocks.error, success: mocks.success } }));

it('пока «Отправить сейчас» выполняется, второй запрос и остановка недоступны, потеря ответа требует сверки', async () => {
  const message = ref<MailMessageDetail>({
    id: 8, folder: 'outbox', direction: 'out', threadId: null, brand: null,
    from: { name: null, email: 'me@example.test' }, to: [{ name: null, email: 'client@example.test' }], cc: [],
    subject: 'Акт', preview: '', date: '2026-03-01T10:00:00Z', unread: false, starred: false, hasAttachments: false,
    isClient: false, contactId: null, contactName: null, labelIds: [], mailboxEmail: null, sendError: 'SMTP 451',
    bodyText: 'Текст', bodyHtml: null, attachments: [],
  });
  const host = document.createElement('div');
  const app = createApp(() => h(MailMessageCard, { expanded: true, message: message.value, labels: [] }));
  const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === label);
  let reject!: (e: Error) => void;
  mocks.retrySend.mockReturnValue(new Promise((_, fail) => { reject = fail; }));
  mocks.stopSend.mockRejectedValue(Object.assign(new Error('Уже отправляется'), { status: 409 }));
  app.mount(host);
  try {
    expect(button('Отправить сейчас')!.className).toContain('min-h-6');
    expect(button('Остановить')!.className).toContain('min-h-6');
    expect(host.querySelectorAll('.mail-addr-wrap').length).toBeGreaterThanOrEqual(2);
    button('Отправить сейчас')!.click();
    button('Отправить сейчас')!.click();
    button('Остановить')!.click();
    reject(new Error('Сервер долго не отвечает. Повторите попытку.'));
    await nextTick();
    expect(mocks.retrySend).toHaveBeenCalledOnce();
    expect(mocks.stopSend).not.toHaveBeenCalled();
    expect(mocks.watchOutbox).toHaveBeenCalledOnce();
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('«Исходящие» и «Отправленные»'));
    message.value = { ...message.value, deliveryUnconfirmed: true };
    await nextTick();
    expect(button('Остановить')).toBeUndefined();
    expect(button('Отправить сейчас')).toBeUndefined();
    expect(host.textContent).toContain('проверьте доставку');
  } finally {
    app.unmount();
  }
});
