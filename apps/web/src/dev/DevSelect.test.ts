// @vitest-environment happy-dom
// Список выбора «Разработки» (GitLab #402): клавиатура, пустые значения, работа внутри окна «Фильтры».
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import DevSelect from './DevSelect.vue';
import { chooseOption, closeSelect, openSelect, selectText, selectTrigger } from './dev-select.test-helper';

let app: App | null = null;
let host: HTMLDivElement;
afterEach(() => { app?.unmount(); app = null; host.remove(); document.body.innerHTML = ''; });

const options = [{ value: '', label: 'Все' }, { value: 'P0', label: 'P0 · блокер' }, { value: null, label: 'Не указана' }];

async function mount(value: Ref<string | null>, inPopover = false): Promise<ReturnType<typeof vi.fn>> {
  const onChange = vi.fn();
  const select = () => h(DevSelect<string | null>, {
    modelValue: value.value, 'onUpdate:modelValue': (v: string | null) => { value.value = v; },
    onChange, options, placeholder: 'Выберите', 'data-test': 'pick',
  });
  host = document.body.appendChild(document.createElement('div'));
  app = createApp(defineComponent(() => () => inPopover
    ? h(Popover, { defaultOpen: true }, () => [h(PopoverTrigger, () => 'Фильтры'), h(PopoverContent, () => h('div', { 'data-test': 'filters' }, [select()]))])
    : select()));
  app.mount(host);
  await new Promise((r) => setTimeout(r, 0));
  await nextTick();
  return onChange;
}

it('выбирает с клавиатуры, в том числе пустую строку и null', async () => {
  const value = ref<string | null>('');
  const onChange = await mount(value);
  expect(selectText('pick')).toBe('Все');
  await chooseOption('pick', 'P0 · блокер');
  expect(value.value).toBe('P0');
  await chooseOption('pick', 'Не указана');
  expect(value.value).toBeNull();
  await chooseOption('pick', 'Все');
  expect(value.value).toBe('');
  expect(onChange.mock.calls.map(([v]) => v)).toEqual(['P0', null, '']);
});

it('значения нет среди пунктов — показана подсказка; повторный выбор того же ничего не меняет', async () => {
  const value = ref<string | null>('нет такого');
  const onChange = await mount(value);
  expect(selectText('pick')).toBe('Выберите');
  await chooseOption('pick', 'Все');
  await chooseOption('pick', 'Все');
  expect(onChange).toHaveBeenCalledOnce();
});

it('набор букв на закрытом списке выбирает пункт, как в родном select', async () => {
  const value = ref<string | null>('');
  await mount(value);
  const type = async (text: string): Promise<void> => {
    for (const key of text) selectTrigger('pick').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    await nextTick();
  };
  await type('не у');
  expect(value.value).toBeNull();
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  await type('щ');
  expect(value.value).toBeNull();
});

it('Escape закрывает список без выбора', async () => {
  const value = ref<string | null>('P0');
  const onChange = await mount(value);
  await openSelect('pick');
  await closeSelect();
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it('выбор внутри всплывающего окна не закрывает окно', async () => {
  const value = ref<string | null>('');
  await mount(value, true);
  await chooseOption('pick', 'P0 · блокер');
  expect(value.value).toBe('P0');
  expect(document.querySelector('[data-test="filters"]')).not.toBeNull();
});
