// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({ req: vi.fn(), saveDraft: vi.fn() }));
vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('../api', () => ({ api: { users: async () => [], mail: { saveDraft: mocks.saveDraft } } }));
vi.mock('../lib/people', () => ({ canBeAssigned: () => true }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 7 } } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: async () => true }));
import CollectionPanel from './CollectionPanel.vue';

let app: App;
let host: HTMLDivElement;
const letter = { subject: 'Счёт № 1', text: 'Остаток 50 RUB' };
function collection(stage = 'none', revision = 0, remaining = 50, extra: Record<string, unknown> = {}) {
  return { today: '2026-03-10', mayWriteOff: true, recipient: 'test@example.com', invoices: [
    { id: 1, number: '1', currency: 'RUB', remaining, age: 2, canCollect: remaining >= 0.5,
      collection: { stage, revision, taskId: null, reason: null, writtenOffAmount: 0 } },
  ], ...extra };
}
function button(label: string) {
  return Array.from(host.querySelectorAll('button')).find(el => el.textContent?.trim() === label);
}
async function click(label: string) {
  expect(button(label)).toBeDefined();
  button(label)!.click();
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
}
async function open(remaining = 50) {
  host = document.createElement('div');
  app = createApp({ render: () => h(CollectionPanel, { recordId: 99, mayEdit: true }) });
  app.mount(host);
  mocks.req.mockResolvedValueOnce(collection('none', 0, remaining));
  await click('Взыскание и списание долга');
}
async function remind() {
  await open();
  mocks.req.mockResolvedValueOnce({ ...collection('reminder', 1), letter });
  await click('Напоминание');
}
afterEach(() => { app.unmount(); vi.resetAllMocks(); });
describe('Взыскание', () => {
  it.each([0.01, 0.49, 0.5])('обе кнопки следуют решению сервера при остатке %s', async amount => {
    await open(amount);
    expect(Boolean(button('Напоминание'))).toBe(amount >= 0.5);
    expect(Boolean(button('Списать остаток в ERP'))).toBe(amount >= 0.5);
  });
  it('списание убирает подготовленное письмо', async () => {
    await remind();
    expect(button('Сохранить черновик письма')).toBeDefined();
    mocks.req.mockResolvedValueOnce({ ...collection('written_off', 2, 0), letter: null });
    await click('Списать остаток в ERP');
    expect(button('Сохранить черновик письма')).toBeUndefined();
    expect(mocks.saveDraft).not.toHaveBeenCalled();
  });
  it.each([[1, 0], [1, 23], [2, 50]])('изменение версии или остатка (%s, %s) блокирует старое требование', async (revision, amount) => {
    await remind();
    mocks.req.mockResolvedValueOnce(collection('reminder', revision, amount));
    await click('Сохранить черновик письма');
    expect(host.textContent).toContain('Старое письмо не сохранено');
    expect(mocks.saveDraft).not.toHaveBeenCalled();
  });
  it('сохраняет письмо после проверки счёта', async () => {
    await remind();
    mocks.req.mockResolvedValueOnce(collection('reminder', 1));
    await click('Сохранить черновик письма');
    expect(mocks.saveDraft).toHaveBeenCalledWith({ ...letter, to: 'test@example.com', recordId: 99 });
  });

  it('предпочитает серверный per-case canEdit вместо props.mayEdit контрагента (Audit 4 #17)', async () => {
    // Контрагент read-only (mayEdit: false), но по сделке сервер разрешил редактирование (canEdit: true).
    host = document.createElement('div');
    app = createApp({ render: () => h(CollectionPanel, { recordId: 99, mayEdit: false }) });
    app.mount(host);
    mocks.req.mockResolvedValueOnce(collection('none', 0, 50, { canEdit: true }));
    await click('Взыскание и списание долга');
    expect(button('Напоминание')).toBeDefined();
    app.unmount();

    // Наоборот: контрагент редактируем (mayEdit: true), но сделка/договор read-only (canEdit: false).
    host = document.createElement('div');
    app = createApp({ render: () => h(CollectionPanel, { recordId: 100, mayEdit: true }) });
    app.mount(host);
    mocks.req.mockResolvedValueOnce(collection('none', 0, 50, { canEdit: false }));
    await click('Взыскание и списание долга');
    expect(button('Напоминание')).toBeUndefined();
    expect(button('Списать остаток в ERP')).toBeUndefined();
  });
});
