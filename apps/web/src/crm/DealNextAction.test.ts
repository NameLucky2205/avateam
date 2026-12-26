// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
const { updateRecord } = vi.hoisted(() => ({ updateRecord: vi.fn().mockResolvedValue({}) }));
vi.mock('../api', () => ({ api: { updateRecord } }));
import DealNextAction from './DealNextAction.vue';
let app: App; let host: HTMLDivElement;
function mount(visibleFieldKeys?: string[], readOnlyFieldKeys: string[] = [], mayEdit = true) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(DealNextAction, { recordId: 12, mayEdit, data: { next_action: 'Позвонить', loss_reason: 'Скрытая причина' }, visibleFieldKeys, readOnlyFieldKeys }) }); app.mount(host);
}
async function type(index: number, value: string) {
  const input = host.querySelectorAll<HTMLInputElement>('input')[index]!;
  input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
}
afterEach(() => { app?.unmount(); host?.remove(); vi.clearAllMocks(); });
describe('карточка следующего действия соблюдает права полей', () => {
  it('скрыта без разрешённых полей', () => { mount(); expect(host.querySelector('section')).toBeNull(); });
  it('не показывает и не отправляет скрытую причину проигрыша', async () => {
    mount(['next_action']);
    expect(host.textContent).not.toContain('Причина проигрыша');
    await type(0, 'Отправить предложение');
    host.querySelector('button')!.click(); await nextTick();
    expect(updateRecord).toHaveBeenCalledWith(12, { data: { next_action: 'Отправить предложение' } });
  });
  it('отключает доступное только для чтения поле и не включает его в правку другого поля', async () => {
    mount(['next_action', 'loss_reason'], ['loss_reason']);
    expect(host.querySelectorAll<HTMLInputElement>('input')[1]!.disabled).toBe(true);
    await type(0, 'Согласовать цену');
    // Даже программный input в отключённое поле не расширяет разрешённый патч.
    await type(1, 'Подменённая причина');
    host.querySelector('button')!.click(); await nextTick();
    expect(updateRecord).toHaveBeenCalledWith(12, { data: { next_action: 'Согласовать цену' } });
  });
  it('не отправляет пустой PATCH и не пересылает неизменённые доступные поля', async () => {
    mount(['next_action', 'loss_reason']);
    expect(host.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    host.querySelector('button')!.click(); await nextTick();
    expect(updateRecord).not.toHaveBeenCalled();
    await type(0, '  Позвонить  ');
    expect(host.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    await type(1, 'Новый бюджет');
    host.querySelector('button')!.click(); await nextTick();
    expect(updateRecord).toHaveBeenCalledWith(12, { data: { loss_reason: 'Новый бюджет' } });
  });
  it('не сохраняет, если все видимые поля закрыты для редактирования', async () => {
    mount(['next_action'], ['next_action']);
    expect(host.querySelector<HTMLInputElement>('input')!.disabled).toBe(true);
    await type(0, 'Попытка изменения');
    expect(host.querySelector<HTMLButtonElement>('button')!.disabled).toBe(true);
    host.querySelector('button')!.click(); await nextTick(); expect(updateRecord).not.toHaveBeenCalled();
  });
});
