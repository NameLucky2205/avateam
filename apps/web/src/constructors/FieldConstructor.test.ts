// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';

vi.mock('../http', () => ({ req: vi.fn() }));
vi.mock('../api', () => ({ api: { directories: vi.fn(async () => []), fieldStats: vi.fn() } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: vi.fn(async () => true) }));
vi.mock('@/components/ui/dialog', () => {
  const slot = defineComponent({
    props: ['open'],
    setup(props, { slots }) {
      return () => (props.open === false ? null : h('div', slots.default?.()));
    },
  });
  const plain = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog: slot, DialogContent: plain, DialogHeader: plain, DialogTitle: plain, DialogFooter: plain };
});

import { req } from '../http';
import { toast } from '@/components/ui/sonner';
import FieldConstructor from './FieldConstructor.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };

const FIELD_TYPES = [
  { key: 'calc', name: 'Вычисляемое поле', group: 'computed', json: 'string', options: ['formula', 'output'] },
  { key: 'number', name: 'Число', group: 'basic', json: 'number', options: ['required'] },
];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

function button(label: string): HTMLButtonElement {
  return Array.from(host?.querySelectorAll('button') ?? []).find((b) => b.textContent?.trim() === label)!;
}

describe('FieldConstructor: создание и редактирование формулы calc-поля (#575)', () => {
  it('создаёт calc-поле с формулой и сообщает о пересчёте существующих записей', async () => {
    vi.mocked(req).mockImplementation(async (url, init) => {
      if (url === '/api/object-types/deal?retired=1') {
        return { id: 1, key: 'deal', name: 'Сделки', base: 'record', status_set_id: null, fields: [], statuses: [] };
      }
      if (url === '/api/field-types') return FIELD_TYPES;
      if (url === '/api/object-types/deal/fields' && init?.method === 'POST') {
        return {
          id: 50, key: 'margin', name: 'Маржа', type: 'calc',
          options: { formula: 'revenue - cost', output: 'number' }, position: 1,
          recalculation: { processed: 42, updated: 42, pending: false },
        };
      }
      return {};
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(FieldConstructor, { objectTypeKey: 'deal' }) });
    app.mount(host);
    await flush();

    button('Поле').click();
    await nextTick();

    const inputs = host.querySelectorAll<HTMLInputElement>('input');
    const nameInput = inputs[0]!;
    nameInput.value = 'Маржа';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    // Без формулы сохранение заблокировано.
    expect(button('Сохранить').disabled).toBe(true);
    expect(host.textContent).toContain('автоматически пересчитаны');

    const formulaInput = host.querySelector<HTMLInputElement>('#fc-formula')!;
    formulaInput.value = 'revenue - cost';
    formulaInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    expect(button('Сохранить').disabled).toBe(false);

    button('Сохранить').click();
    await flush();

    const post = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/object-types/deal/fields' && init?.method === 'POST');
    expect(JSON.parse(post?.[1]?.body as string)).toMatchObject({
      key: 'marzha',
      name: 'Маржа',
      type: 'calc',
      options: { formula: 'revenue - cost', output: 'number' },
    });
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('42'));
  });

  it('при редактировании формулы calc-поля отправляет обновлённую формулу и показывает фоновый статус', async () => {
    vi.mocked(req).mockImplementation(async (url, init) => {
      if (url === '/api/object-types/deal?retired=1') {
        return {
          id: 1, key: 'deal', name: 'Сделки', base: 'record', status_set_id: null, statuses: [],
          fields: [
            { id: 50, key: 'margin', name: 'Маржа', type: 'calc', options: { formula: 'revenue - cost', output: 'money' }, set_name: '', position: 1 },
          ],
        };
      }
      if (url === '/api/field-types') return FIELD_TYPES;
      if (url === '/api/fields/50' && init?.method === 'PATCH') {
        return { ok: true, recalculation: { processed: 500, updated: 500, pending: true } };
      }
      return {};
    });

    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(FieldConstructor, { objectTypeKey: 'deal' }) });
    app.mount(host);
    await flush();

    expect(host.textContent).toContain('формула: revenue - cost');

    host.querySelector<HTMLButtonElement>('button[aria-label="Изменить"]')!.click();
    await nextTick();

    const formulaInput = host.querySelector<HTMLInputElement>('#fc-formula')!;
    expect(formulaInput.value).toBe('revenue - cost');
    formulaInput.value = 'revenue - cost - tax';
    formulaInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    button('Сохранить').click();
    await flush();

    const patch = vi.mocked(req).mock.calls.find(([url, init]) => url === '/api/fields/50' && init?.method === 'PATCH');
    expect(JSON.parse(patch?.[1]?.body as string)).toEqual({
      name: 'Маржа',
      options: { formula: 'revenue - cost - tax', output: 'money' },
    });
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('в фоне'));
  });
});
