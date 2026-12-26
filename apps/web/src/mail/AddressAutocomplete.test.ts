// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { MailContactSuggestion } from '../api';
import { chipsFromValue, composeAddresses, splitTyped } from './address-chips';

const { suggestContacts } = vi.hoisted(() => ({ suggestContacts: vi.fn() }));
vi.mock('../api', () => ({ api: { mail: { suggestContacts } } }));

import AddressAutocomplete from './AddressAutocomplete.vue';

let app: App;
let host: HTMLDivElement;
const model = ref('');

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) { await Promise.resolve(); await nextTick(); } };
const input = (): HTMLInputElement => host.querySelector('input')!;
const chips = (): string[] => [...host.querySelectorAll('[data-address-chip]')].map((c) => c.textContent?.trim() ?? '');

async function type(value: string): Promise<void> {
  input().value = value;
  input().dispatchEvent(new Event('input'));
  await flush();
}

async function press(key: string): Promise<void> {
  input().dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  suggestContacts.mockReset().mockResolvedValue([]);
  model.value = '';
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(AddressAutocomplete, {
      modelValue: model.value,
      'onUpdate:modelValue': (v: string) => { model.value = v; },
    }),
  });
  app.mount(host);
});

afterEach(() => {
  app.unmount();
  host.remove();
  vi.useRealTimers();
});

describe('поле «Кому» (жучок №114)', () => {
  it('Enter превращает адрес в чип, и второй адрес не затирает первый', async () => {
    await type('xxx@avateam.ru');
    await press('Enter');
    expect(chips()).toEqual(['xxx@avateam.ru']);
    expect(input().value).toBe('');

    await type('external@mail.example.com');
    expect(model.value).toBe('xxx@avateam.ru, external@mail.example.com');
    await press('Enter');
    expect(chips()).toEqual(['xxx@avateam.ru', 'external@mail.example.com']);
  });

  it('запятая и вставка списка дают чипы, Backspace возвращает последний адрес в правку', async () => {
    await type('a@x.ru; b@y.ru, c@');
    expect(chips()).toEqual(['a@x.ru', 'b@y.ru']);
    expect(input().value).toBe('c@');

    await type('');
    await press('Backspace');
    expect(chips()).toEqual(['a@x.ru']);
    expect(input().value).toBe('b@y.ru');
    expect(model.value).toBe('a@x.ru, b@y.ru');
  });

  it('адреса, подставленные окном письма, сразу чипами', async () => {
    model.value = 'client@x.ru, boss@x.ru';
    await flush();
    expect(chips()).toEqual(['client@x.ru', 'boss@x.ru']);
  });
});

describe('подсказка адресов (жучок №195)', () => {
  it('после выбора адреса не открывается снова от запоздавшего ответа', async () => {
    const late: { resolve: (v: MailContactSuggestion[]) => void } = { resolve: () => {} };
    suggestContacts
      .mockResolvedValueOnce([{ name: 'Иванов', email: 'ivanov@x.ru' }])
      .mockReturnValueOnce(new Promise((resolve) => { late.resolve = resolve; }));
    await type('iv');
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();

    await type('iva');
    await vi.advanceTimersByTimeAsync(200);
    host.querySelector<HTMLElement>('[role="option"]')!.dispatchEvent(new MouseEvent('mousedown', { cancelable: true }));
    await flush();
    expect(chips()).toEqual(['ivanov@x.ru']);

    late.resolve([{ name: 'Иванова', email: 'ivanova@x.ru' }]);
    await flush();
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });
});

describe('разбор адресов', () => {
  it('склейка и разбор согласованы', () => {
    expect(composeAddresses(['a@x.ru'], ' b@y.ru ')).toBe('a@x.ru, b@y.ru');
    expect(splitTyped(['a@x.ru'], 'A@X.ru, c@z.ru')).toEqual({ chips: ['a@x.ru'], draft: 'c@z.ru' });
    expect(chipsFromValue(' a@x.ru ;; b@y.ru, ')).toEqual(['a@x.ru', 'b@y.ru']);
    expect(chipsFromValue('Иван Петров <Ivan@Client.ru>')).toEqual(['Ivan@Client.ru']);
  });
});
