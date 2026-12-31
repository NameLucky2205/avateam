// @vitest-environment happy-dom
// Список обращений (AVA-61486): оператор берёт несколько ничьих обращений
// одной кнопкой, а ответить на письмо или перезвонить может прямо из строки.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import * as confirmDialog from '@/lib/confirm-dialog';

const { api, toast, user } = vi.hoisted(() => ({
  api: {
    objectType: vi.fn(), searchRecords: vi.fn(), recordCounts: vi.fn(), takeTicket: vi.fn(), markTicketSpam: vi.fn(), callBack: vi.fn(),
    teams: vi.fn(), users: vi.fn(), dadataConfigured: vi.fn(), recordsBatch: vi.fn(),
  },
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  user: { value: { id: 7, role: 'member', name: 'Анна' } as { id: number; role: string; name: string } },
}));
vi.mock('../api', () => ({ api }));
vi.mock('@/components/ui/sonner', () => ({ toast }));
vi.mock('../auth', async () => {
  const { ref: vueRef } = await import('vue');
  const current = vueRef(user.value);
  return { currentUser: { get value() { return current.value; }, set value(v) { current.value = v; } } };
});
vi.mock('../channels/use-call-back', () => ({ useCallBack: () => ({ availability: ref({ available: true, extension: '101', reason: null }) }) }));

import RecordsView from '../RecordsView.vue';
import { currentUser } from '../auth';

const NOW = new Date('2026-11-22T12:00:00Z');
const meta = {
  key: 'ticket', name: 'Обращения', fields: [],
  statuses: [{ id: 1, key: 'new', name: 'Новое', color: '#3d85c6', active: true, position: 0 }],
};
const base = {
  objectTypeKey: 'ticket', statusKey: 'new', statusName: 'Новое', updatedAt: '2026-11-22T09:30:00Z',
  takenAt: null, takenBy: null, takenByName: null, assignees: [], clientWaitingSince: null,
  counterpartyName: 'Альфа', counterpartyId: 5, dueAt: null, slaDeadlineAt: null, slaWarningAt: null,
};
const letter = { ...base, id: 61392, title: 'Альфа — запрос пароля', createdAt: '2026-11-22T09:30:00Z', contactName: 'Волкова Марина',
  ticketReply: { channel: 'email', reason: null, sourceActionId: 100 },
  data: { channelKey: 'email', channel: 'E-mail', externalId: 'm.volkova@example.com' } };
const call = { ...base, id: 61400, title: 'Пропущенный звонок', createdAt: '2026-11-22T10:00:00Z', contactName: 'Иванов Пётр',
  data: { channelKey: 'phone', channel: 'Телефон', externalId: '79000000049' } };
const borisHolds = { ...base, id: 61410, title: 'Счёт на продление', createdAt: '2026-11-22T10:30:00Z', contactName: 'Ковалёва Ольга',
  ticketReply: { channel: 'email', reason: null, sourceActionId: 120 },
  data: { channelKey: 'email', channel: 'E-mail', externalId: 'o.kovaleva@example.com' },
  assignees: [{ id: 9, name: 'Борис', role: 'assignee' }], takenAt: '2026-11-22T10:35:00Z', takenBy: 9, takenByName: 'Борис' };

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); await nextTick(); } };
function mount(): void {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(RecordsView, { objectTypeKey: 'ticket', teamId: null, filter: { statusState: 'open' } }) });
  app.mount(host);
}
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent?.trim() === text);
const rowOf = (title: string) => [...host!.querySelectorAll<HTMLElement>('tr[data-kind="row"]')].find((tr) => tr.textContent?.includes(title))!;
const check = async (title: string) => { rowOf(title).querySelector<HTMLButtonElement>('button[role="checkbox"]')!.click(); await flush(); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
  currentUser.value = { id: 7, role: 'member', name: 'Анна' } as never;
  api.objectType.mockResolvedValue(meta);
  api.searchRecords.mockResolvedValue({ data: [letter, call, borisHolds], meta: { total: 3, page: 1, limit: 200 } });
  api.recordCounts.mockImplementation(async (body: { buckets: Record<string, unknown> }) => ({ total: 3, counts: Object.fromEntries(Object.keys(body.buckets).map((k) => [k, 1])) }));
  api.takeTicket.mockResolvedValue({ reactionSeconds: 600, alreadyTaken: false });
  api.callBack.mockResolvedValue({ ok: true, extension: '101' });
  api.teams.mockResolvedValue([]); api.users.mockResolvedValue([]); api.dadataConfigured.mockResolvedValue({ configured: false });
});
afterEach(() => { app?.unmount(); host?.remove(); document.body.innerHTML = ''; vi.clearAllMocks(); vi.useRealTimers(); });

describe('массовое «Взять» в списке обращений', () => {
  it('сотрудник отмечает обращения и берёт ничьи одной кнопкой; статус и удаление ему не показаны', async () => {
    mount(); await flush();
    await check('Альфа — запрос пароля'); await check('Пропущенный звонок'); await check('Счёт на продление');
    expect(document.body.textContent).toContain('Выбрано 3');
    expect(button('Удалить')).toBeUndefined();
    expect(button('На удаление')).toBeUndefined();
    const take = button('Взять 2')!;
    expect(take).toBeTruthy();
    const loads = api.searchRecords.mock.calls.length;
    take.click(); await flush();
    expect(api.takeTicket.mock.calls.map(([id]) => id)).toEqual([61392, 61400]);
    expect(toast.success).toHaveBeenCalledWith('Взято 2 обращения', undefined);
    expect(document.body.textContent).not.toContain('Выбрано');
    expect(api.searchRecords.mock.calls.length).toBeGreaterThan(loads);
  });

  it('отказ сервера по одному обращению не останавливает остальные и виден с номером', async () => {
    api.takeTicket.mockImplementation(async (id: number) => {
      if (id === 61392) throw new Error('Обращение уже взял в работу: Борис');
      return { reactionSeconds: 60, alreadyTaken: false };
    });
    mount(); await flush();
    await check('Альфа — запрос пароля'); await check('Пропущенный звонок');
    button('Взять 2')!.click(); await flush();
    expect(api.takeTicket).toHaveBeenCalledTimes(2);
    expect(toast.warning).toHaveBeenCalledWith('Взято 1 из 2 обращений', { description: '№61392: Обращение уже взял в работу: Борис' });
  });

  it('из выбранных брать нечего — кнопка неактивна и говорит почему', async () => {
    mount(); await flush();
    await check('Счёт на продление');
    const take = button('Взять 0')!;
    expect(take.disabled).toBe(true);
    expect(take.title).toContain('уже в работе');
  });
});

describe('«Спам N» в списке обращений (23.11.2026)', () => {
  it('сотрудник закрывает как спам ничьи и свои; чужое обращение Бориса не трогаем', async () => {
    api.markTicketSpam.mockResolvedValue({ recordId: 0, alreadySpam: false, sender: 'promo.example' });
    const confirm = vi.spyOn(confirmDialog, 'openConfirmDialog').mockResolvedValue(true);
    mount(); await flush();
    await check('Альфа — запрос пароля'); await check('Пропущенный звонок'); await check('Счёт на продление');
    button('Спам 2')!.click(); await flush();
    expect(confirm.mock.calls[0]?.[0]?.title).toContain('Закрыть как спам 2 обращения?');
    expect(api.markTicketSpam.mock.calls.map(([id]) => id)).toEqual([61392, 61400]);
    expect(toast.success).toHaveBeenCalledWith('Закрыто как спам: 2 обращения', undefined);
    expect(document.body.textContent).not.toContain('Выбрано');
    confirm.mockRestore();
  });

  it('без подтверждения ничего не закрываем', async () => {
    const confirm = vi.spyOn(confirmDialog, 'openConfirmDialog').mockResolvedValue(false);
    mount(); await flush();
    await check('Альфа — запрос пароля');
    button('Спам 1')!.click(); await flush();
    expect(api.markTicketSpam).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Выбрано 1');
    confirm.mockRestore();
  });

  it('из выбранных закрыть нечего — кнопка неактивна и говорит почему', async () => {
    mount(); await flush();
    await check('Счёт на продление');
    const spam = button('Спам 0')!;
    expect(spam.disabled).toBe(true);
    expect(spam.title).toContain('ведёт другой');
  });
});

describe('быстрая связь с клиентом из строки', () => {
  it('у письма — «Ответить», у звонка — «Позвонить», у обращения Бориса — ничего', async () => {
    mount(); await flush();
    expect(rowOf('Альфа — запрос пароля').querySelector('button[aria-label="Ответить клиенту: обращение №61392"]')).toBeTruthy();
    expect(rowOf('Пропущенный звонок').querySelector('[data-test="call-button"]')).toBeTruthy();
    const held = rowOf('Счёт на продление');
    expect(held.querySelector('button[aria-label^="Ответить клиенту"]')).toBeNull();
    expect(held.querySelector('[data-test="call-button"]')).toBeNull();
  });

  it('администратору можно ответить и по обращению, которое ведёт другой', async () => {
    currentUser.value = { id: 1, role: 'admin', name: 'Антон' } as never;
    mount(); await flush();
    expect(rowOf('Счёт на продление').querySelector('button[aria-label="Ответить клиенту: обращение №61410"]')).toBeTruthy();
  });

  it('«Позвонить» из строки сообщает о звонке уведомлением, не сжимая строку', async () => {
    mount(); await flush();
    rowOf('Пропущенный звонок').querySelector<HTMLButtonElement>('[data-test="call-button"]')!.click(); await flush();
    expect(api.callBack).toHaveBeenCalledWith(61400, '79000000049');
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('добавочный 101'));
    expect(rowOf('Пропущенный звонок').querySelector('[data-test="call-button-message"]')).toBeNull();
  });
});
