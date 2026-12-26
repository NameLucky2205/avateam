// @vitest-environment happy-dom
// «Ответить» из строки списка обращений (AVA-61486): окно с последними
// письмами клиента и тем же полем ответа, что в карточке.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const { api } = vi.hoisted(() => ({ api: { recordActions: vi.fn() } }));
vi.mock('../api', () => ({ api }));
// Поле ответа проверено своими тестами — здесь важно, что оно на месте и что после отправки окно закрывается.
vi.mock('./ClientReplyBox.vue', async () => {
  const { h: hh } = await import('vue');
  return {
    __esModule: true,
    default: {
      props: { recordId: Number, channel: String, clientName: String, compact: Boolean }, emits: ['sent'],
      setup: (p: { recordId: number; channel: string; clientName: string; compact: boolean }, { emit }: { emit: (e: 'sent') => void }) => () =>
        hh('button', { 'data-test': 'reply-box', 'data-compact': String(p.compact), onClick: () => emit('sent') }, `поле ответа ${p.recordId} ${p.channel} ${p.clientName}`),
    },
  };
});

import TicketQuickReply from './TicketQuickReply.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const sent = vi.fn();
const flush = async () => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); await nextTick(); } };
const letter = { id: 11, type: 'email', channel: 'email', direction: 'in', text: 'Не могу войти, сбросьте пароль', createdAt: '2026-11-22T09:30:00Z',
  payload: { subject: 'Пароль от кабинета', from: { email: 'm.volkova@example.com', name: 'Марина Волкова' } } };

function mount(): void {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(TicketQuickReply, { recordId: 61392, sourceActionId: 11, channel: 'E-mail', clientName: 'Волкова Марина', title: 'Альфа — запрос пароля', onSent: sent }) });
  app.mount(host);
}
const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-label="Ответить клиенту: обращение №61392"]')!;

beforeEach(() => {
  api.recordActions.mockResolvedValue({ actions: [
    { id: 10, type: 'comment', channel: null, direction: null, text: 'внутреннее', createdAt: '2026-11-22T09:00:00Z' },
    letter,
  ], hasMore: false, oldestId: 10 });
});
afterEach(() => { app?.unmount(); host?.remove(); document.body.innerHTML = ''; vi.clearAllMocks(); });

describe('быстрый ответ из строки обращения', () => {
  it('до нажатия ничего не грузит — список не платит за каждую строку', async () => {
    mount(); await flush();
    expect(trigger()).toBeTruthy();
    expect(api.recordActions).not.toHaveBeenCalled();
  });

  it('по нажатию показывает последнее письмо клиента и поле ответа', async () => {
    mount(); await flush();
    trigger().click(); await flush();
    expect(api.recordActions).toHaveBeenCalledWith(61392, expect.any(Number), 30);
    const text = document.body.textContent ?? '';
    expect(text).toContain('Марина Волкова');
    expect(text).toContain('Пароль от кабинета');
    expect(text).toContain('Не могу войти, сбросьте пароль');
    expect(text).not.toContain('внутреннее');
    const box = document.querySelector('[data-test="reply-box"]');
    expect(box?.textContent).toBe('поле ответа 61392 E-mail Волкова Марина');
    // В окне — без отступов карточки и без «комментарии ниже»: комментариев тут нет.
    expect(box?.getAttribute('data-compact')).toBe('true');
    expect(box?.getAttribute('source-action-id')).toBe('11');
  });

  it('после отправки закрывается и сообщает списку, чтобы тот обновился', async () => {
    mount(); await flush();
    trigger().click(); await flush();
    document.querySelector<HTMLButtonElement>('[data-test="reply-box"]')!.click(); await flush();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-test="reply-box"]')).toBeNull();
  });

  it('переписка не загрузилась — причина видна, а ответить всё равно можно', async () => {
    api.recordActions.mockRejectedValue(new Error('Запись не найдена'));
    mount(); await flush();
    trigger().click(); await flush();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Запись не найдена');
    expect(document.querySelector('[data-test="reply-box"]')).toBeTruthy();
  });
});
