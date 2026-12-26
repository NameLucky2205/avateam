// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const { req, mergeRecord, confirmAction } = vi.hoisted(() => ({ req: vi.fn(), mergeRecord: vi.fn(), confirmAction: vi.fn() }));
vi.mock('../http', () => ({ req }));
vi.mock('../api', () => ({ api: { mergeRecord } }));
vi.mock('@/lib/action-help', () => ({ confirmAction }));
import PossibleDuplicates from './PossibleDuplicates.vue';

const result = { groups: [{ reasons: ['Совпадает ИНН'], records: [
  { id: 21, title: 'Первый', objectTypeKey: 'counterparty' },
  { id: 42, title: 'Второй', objectTypeKey: 'counterparty' },
] }], checked: 2, truncated: false };
let app: App;
const button = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
const radios = () => document.querySelectorAll<HTMLInputElement>('input[type=radio]');
const flush = async () => { for (let i = 0; i < 6; i++) await nextTick(); };

beforeEach(async () => {
  req.mockResolvedValue(result);
  app = createApp({ render: () => h(PossibleDuplicates) });
  app.mount(document.body.appendChild(document.createElement('div')));
  button('Возможные дубли')!.click();
  await flush();
});
afterEach(() => { app.unmount(); document.body.innerHTML = ''; vi.resetAllMocks(); });

describe('объединение дублей', () => {
  it('передаёт в подтверждение выбранную основную карточку и обновляет отчёт после слияния', async () => {
    expect(button('Объединить в #21')).toBeUndefined();
    expect(radios()).toHaveLength(2);
    radios()[1]!.click(); await flush();
    confirmAction.mockResolvedValue(true);
    button('Объединить в #42')!.click(); await flush();
    expect(confirmAction).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ effect: expect.stringContaining('#21 перейдут в #42') }), { destructive: true, confirmLabel: 'Объединить' });
    expect(mergeRecord).toHaveBeenCalledExactlyOnceWith(21, 42);
    expect(req).toHaveBeenCalledTimes(2);
    expect(radios()[1]!.checked).toBe(false);
  });
  it('закрывает отчёт при переходе к карточке', async () => {
    button('#42 Второй')!.click(); await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mergeRecord).not.toHaveBeenCalled();
  });
  it('отмена сохраняет обе карточки и выбор', async () => {
    radios()[0]!.click(); await flush();
    confirmAction.mockResolvedValue(false);
    button('Объединить в #21')!.click(); await flush();
    expect(mergeRecord).not.toHaveBeenCalled();
    expect(radios()[0]!.checked).toBe(true);
  });
});
