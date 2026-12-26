// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { TicketSlaStatus } from '@avateam/shared';
import HelpdeskPanel from './HelpdeskPanel.vue';

const req = vi.hoisted(() => vi.fn());
vi.mock('../../http', () => ({ req }));
vi.mock('../../api', () => ({ api: { teams: async () => [] } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: vi.fn(), TEAM_FEED_HELP: '' }));
vi.mock('./HelpdeskRoutingPanel.vue', () => ({ default: { render: () => null } }));

const statuses = [
  { key: 'new', name: 'Новое', minutes: 45 },
  { key: 'in_progress', name: 'В работе', minutes: 90 },
];
const schedule = { timeZone: 'Asia/Yakutsk', days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };

let app: App;
let host: HTMLDivElement;
async function mount(slaStatuses: TicketSlaStatus[] = statuses) {
  req.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/stats')) return { operators: [], queue: { waiting: 0 } };
    if (url.includes('/reply-templates')) return [];
    return {
      distribution: { mode: 'queue' }, lines: [], mailboxes: [], slaStatuses,
      sla: init ? JSON.parse(String(init.body)) : { schedule, levels: { Приоритетный: { new: 1 } } },
    };
  });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(HelpdeskPanel);
  app.mount(host);
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
  req.mockClear();
}

afterEach(() => { app.unmount(); host.remove(); vi.clearAllMocks(); });

const output = () => host.querySelector('[role="status"]')?.textContent;
const save = () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Сохранить SLA'))!;
const input = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const start = () => host.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
function select(label: string) {
  return [...host.querySelectorAll('label')].find(l => l.textContent?.trim().startsWith(label))!.querySelector('select')!;
}
async function set(field: HTMLInputElement | HTMLSelectElement, value: string) {
  field.value = value;
  field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  await nextTick();
}

describe('проверка SLA в настройках без изменения рабочей политики', () => {
  it('использует лимит статуса, уровень клиента и черновик до сохранения, переносит секунды на понедельник', async () => {
    await mount();
    const limit = input('Базовый: лимит «Новое», минут');
    expect(limit.placeholder).toBe('45');
    await set(start(), '2026-12-11T17:59:30');
    expect(host.textContent).toContain('Asia/Yakutsk');
    expect(output()).toMatch(/14\.12\.2026.*09:44:30.*GMT\+9.*45 мин/);
    await set(limit, '5');
    expect(output()).toContain('09:04:30');
    await set(select('Уровень клиента'), 'Приоритетный');
    expect(output()).toContain('09:00:30');
    await set(input('Начало рабочего дня'), '10:00');
    expect(output()).toContain('10:00:30');
    expect(req).not.toHaveBeenCalled();
    save().click();
    await nextTick();
    expect(req).toHaveBeenCalledTimes(1);
    const [url, init] = req.mock.calls[0]!;
    expect([url, init.method]).toEqual(['/api/helpdesk/sla', 'PUT']);
    expect(JSON.parse(init.body)).toEqual({
      schedule: { ...schedule, from: '10:00' }, levels: { Базовый: { new: 5 }, Приоритетный: { new: 1 }, Стандартный: {} },
    });
  });

  it('считает утро после смены только при явном выборе и сохраняет ночной график', async () => {
    await mount();
    const overnight = host.querySelector<HTMLButtonElement>('[aria-label="Смена заканчивается на следующий день"]')!;
    await set(start(), '2026-12-12T05:30');
    await set(input('Начало рабочего дня'), '22:00');
    await set(input('Конец рабочего дня'), '06:00');
    expect(save().disabled).toBe(true);
    expect(output()).toBeFalsy();
    overnight.click();
    await nextTick();
    expect(save().disabled).toBe(false);
    expect(output()).toMatch(/14\.12\.2026.*22:15:00/);
    expect(host.textContent).toContain('Ночная смена');
    expect(req).not.toHaveBeenCalled();
    save().click();
    await nextTick();
    await nextTick();
    expect(req).toHaveBeenCalledTimes(1);
    expect(JSON.parse(req.mock.calls[0]![1].body).schedule).toEqual({
      ...schedule, from: '22:00', to: '06:00', overnight: true,
    });
    expect(overnight.getAttribute('aria-checked')).toBe('true');
    expect(output()).toMatch(/14\.12\.2026.*22:15:00/);
    overnight.click();
    await nextTick();
    expect(save().disabled).toBe(true);
    expect(output()).toBeFalsy();
  });

  it('для входящего берёт первый фактический статус, при переходе учитывает собственный лимит и 24/7', async () => {
    await mount([{ key: 'incoming', name: 'Входящее', minutes: 13 }, ...statuses]);
    await set(start(), '2026-12-12T10:00');
    expect(output()).toMatch(/14\.12\.2026.*09:13:00/);
    await set(select('Статус обращения'), 'in_progress');
    expect(output()).toContain('10:30:00');
    await set(input('Базовый: лимит «В работе», минут'), '17');
    expect(output()).toContain('09:17:00');
    host.querySelector<HTMLButtonElement>('[aria-label="Считать только рабочее время"]')!.click();
    await nextTick();
    expect(host.textContent).toContain('24/7');
    expect(output()).toMatch(/12\.12\.2026.*10:17:00/);
    expect(req).not.toHaveBeenCalled();
  });

  it('отключённый срок нельзя вернуть подстановкой лимита уровня', async () => {
    await mount([{ key: 'new', name: 'Новое', minutes: null }]);
    await set(select('Уровень клиента'), 'Приоритетный');
    expect(output()).toContain('нет срока');
    expect(input('Базовый: лимит «Новое», минут').placeholder).toBe('без срока');
  });

  it('не выдумывает срок при отсутствии статусов', async () => {
    await mount([]);
    expect(host.textContent).toContain('Список статусов недоступен');
    expect(output()).toBeFalsy();
  });

  it('отличает ошибки примера от ошибок графика, сохраняет введённое время при исправлении пояса', async () => {
    await mount();
    await set(start(), '');
    expect(output()).toContain('Укажите существующую дату');
    expect(save().disabled).toBe(false);
    await set(start(), '2026-03-29T02:15');
    await set(input('Часовой пояс'), 'Europe/');
    expect(output()).toBeFalsy();
    expect(save().disabled).toBe(true);
    await set(input('Часовой пояс'), 'Europe/Berlin');
    expect(output()).toContain('Укажите существующую дату');
    expect(start().getAttribute('aria-invalid')).toBe('true');
    await set(start(), '2026-03-29T03:15');
    expect(output()).toMatch(/30\.03\.2026.*09:45:00/);
    await set(input('Базовый: лимит «Новое», минут'), '-1');
    expect(save().disabled).toBe(true);
    expect(output()).toBeFalsy();
    expect(req).not.toHaveBeenCalled();
  });
});
