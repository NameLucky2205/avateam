// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import ActivityPanel from './ActivityPanel.vue';

const mocks = vi.hoisted(() => ({ req: vi.fn(), sectionOpen: vi.fn() }));
vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('../auth', () => ({ sectionOpen: mocks.sectionOpen }));

const period = { dateFrom: '2026-10-12T15:00:00.000Z', dateTo: '2026-10-19T15:00:00.000Z', timeZone: 'Asia/Yakutsk' };
const teamId = ref(7);
const range = ref({ ...period });
const all = vi.fn();
const open = vi.fn();
const page = (title: string) => ({
  entries: [{ actionId: 1, recordId: 12, recordTitle: title, text: 'Текст входящего', channel: 'email', occurredAt: period.dateFrom }],
});
const flush = async () => { await nextTick(); await Promise.resolve(); await nextTick(); };
let app: App;
let host: HTMLElement;
async function mount() {
  host = document.createElement('div');
  app = createApp({ render: () => h(ActivityPanel, { range: range.value, teamId: teamId.value, onAll: all, onOpenRecord: open }) });
  app.mount(host);
  await flush();
}
beforeEach(() => {
  vi.clearAllMocks();
  teamId.value = 7;
  range.value = { ...period };
  mocks.sectionOpen.mockReturnValue(true);
  mocks.req.mockResolvedValue(page('Клиент'));
});
afterEach(() => { app.unmount(); });

describe('Входящие в «Обзоре»', () => {
  it('учитывает команду и период, открывает полную ленту и карточку', async () => {
    await mount();
    const url = new URL(mocks.req.mock.calls[0]![0], 'https://erp.test');
    expect(url.pathname).toBe('/api/inbound/queue');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      teamId: '7', from: period.dateFrom, to: '2026-10-19T14:59:59.999Z', status: 'all', direction: 'in', limit: '12',
    });
    host.querySelector('li button')!.dispatchEvent(new MouseEvent('click'));
    expect(open).toHaveBeenCalledWith(12);
    [...host.querySelectorAll('button')].find((item) => item.textContent?.includes('Вся лента'))!.click();
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('обновляет ленту при смене дат, без дублирования при тех же границах', async () => {
    await mount();
    range.value = { ...period };
    await flush();
    expect(mocks.req).toHaveBeenCalledTimes(1);
    range.value = { ...period, dateFrom: '2026-10-11T15:00:00.000Z' };
    await flush();
    expect(mocks.req).toHaveBeenCalledTimes(2);
    expect(new URL(mocks.req.mock.calls.at(-1)![0], 'https://erp.test').searchParams.get('from')).toBe(range.value.dateFrom);
  });

  it('отбрасывает запоздалый ответ другой команды', async () => {
    let finish!: (value: unknown) => void;
    mocks.req.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    await mount();
    teamId.value = 8;
    await flush();
    expect(mocks.req.mock.calls.at(-1)![0]).toContain('teamId=8');
    finish(page('Старое сообщение'));
    await flush();
    expect(host.textContent).toContain('Клиент');
    expect(host.textContent).not.toContain('Старое сообщение');
  });

  it('закрытый раздел не запрашивает и не предлагает открыть', async () => {
    mocks.sectionOpen.mockReturnValue(false);
    await mount();
    expect(mocks.req).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Раздел «Каналы» закрыт');
    expect(host.textContent).not.toContain('Вся лента');
  });

  it('отличает ошибку от пустого списка и повторяет запрос', async () => {
    mocks.req.mockRejectedValueOnce(new Error('Ошибка сети')).mockResolvedValueOnce({ entries: [] });
    await mount();
    expect(host.textContent).toContain('Ошибка сети');
    expect(host.textContent).not.toContain('Пока тихо');
    host.querySelector<HTMLButtonElement>('[role=alert] button')!.click();
    await flush();
    expect(host.textContent).toContain('Пока тихо');
  });
});
