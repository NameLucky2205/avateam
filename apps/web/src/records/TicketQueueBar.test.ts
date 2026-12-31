// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive, type App } from 'vue';
import TicketQueueBar from './TicketQueueBar.vue';
import * as confirmDialog from '@/lib/confirm-dialog';

const { req } = vi.hoisted(() => ({ req: vi.fn().mockResolvedValue({ reactionSeconds: 30, alreadyTaken: false }) }));
vi.mock('../http', () => ({ req }));
const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('@/components/ui/sonner', () => ({ toast }));
let app: App;
let host: HTMLDivElement;
function mount(canTake: boolean) {
  req.mockClear();
  const props = reactive({ canTake, userId: 1, ticket: {
    id: 100, objectTypeKey: 'ticket', statusKey: 'new', createdAt: new Date().toISOString(),
    takenAt: null, takenBy: null, takenByName: null, assignees: [],
  } });
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(TicketQueueBar, props) }); app.mount(host);
  return props;
}
afterEach(() => { app?.unmount(); host?.remove(); });
describe('права на взятие обращения', () => {
  it('предупреждает о несостоявшемся переходе при сохранённом назначении', async () => {
    mount(true);
    toast.success.mockClear();
    req.mockResolvedValueOnce({ alreadyTaken: false, reactionSeconds: 30, statusWarning: 'Статус остался «Новое»' });
    host.querySelector<HTMLButtonElement>('button')!.click();
    await nextTick();
    expect(toast.warning).toHaveBeenCalledWith('Статус остался «Новое»');
    expect(toast.success).not.toHaveBeenCalled();
  });
  it('наблюдатель видит очередь без кнопки взятия', () => {
    mount(false);
    expect(host.textContent).toContain('В очереди');
    expect(host.querySelector('button')).toBeNull();
    expect(req).not.toHaveBeenCalled();
  });
  it('оператор может взять обращение', async () => {
    mount(true);
    host.querySelector<HTMLButtonElement>('button')!.click();
    await nextTick();
    expect(req).toHaveBeenCalledWith('/api/records/100/take', { method: 'POST' });
  });
  it('отзыв права убирает кнопку и блокирует обработчик ранее показанной кнопки', async () => {
    const props = mount(true);
    const button = host.querySelector<HTMLButtonElement>('button')!;
    props.canTake = false;
    await nextTick();
    expect(host.querySelector('button')).toBeNull();
    button.click();
    expect(req).not.toHaveBeenCalled();
  });
});

describe('«Спам» в полосе очереди (23.11.2026)', () => {
  const spamButton = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Спам'));

  it('после подтверждения закрывает как спам и говорит, чьи письма больше не станут обращениями', async () => {
    mount(true);
    req.mockResolvedValueOnce({ recordId: 100, alreadySpam: false, sender: 'promo.example' });
    const confirm = vi.spyOn(confirmDialog, 'openConfirmDialog').mockResolvedValue(true);
    spamButton()!.click();
    await nextTick(); await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick();
    expect(confirm.mock.calls[0]?.[0]?.title).toContain('Закрыть обращение как спам?');
    expect(req).toHaveBeenCalledWith('/api/records/100/spam', { method: 'POST' });
    expect(toast.success).toHaveBeenCalledWith('Закрыто как спам', { description: 'Письма promo.example больше не станут обращениями' });
    confirm.mockRestore();
  });

  it('отказ в подтверждении — ничего не отправляем', async () => {
    mount(true);
    const confirm = vi.spyOn(confirmDialog, 'openConfirmDialog').mockResolvedValue(false);
    spamButton()!.click();
    await nextTick(); await Promise.resolve();
    expect(req).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('без права вести обращение кнопки нет', () => {
    mount(false);
    expect(spamButton()).toBeUndefined();
  });
});
