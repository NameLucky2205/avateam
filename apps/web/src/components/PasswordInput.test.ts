// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, expect, it } from 'vitest';
import PasswordInput from './PasswordInput.vue';

let app: App | undefined;
let host: HTMLDivElement;
function mount(props: { modelValue: string; disabled?: boolean; required?: boolean }): void {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(PasswordInput, props) }); app.mount(host);
}
afterEach(() => { app?.unmount(); host?.remove(); });

it('блокирует сам input и кнопку показа пароля, а не только обёртку', () => {
  mount({ modelValue: '', disabled: true });
  expect(host.querySelector('input')!.disabled).toBe(true);
  expect(host.querySelector('button')!.disabled).toBe(true);
});

it('включает показ пароля в порядок Tab и меняет только видимость и имя кнопки', async () => {
  mount({ modelValue: 'test-only-password' });
  const input = host.querySelector('input')!;
  const toggle = host.querySelector('button')!;
  expect(toggle.tabIndex).toBe(0);
  expect(toggle.type).toBe('button');
  toggle.focus();
  for (const [type, name] of [['text', 'Скрыть пароль'], ['password', 'Показать пароль']]) {
    toggle.click();
    await nextTick();
    expect(document.activeElement).toBe(toggle);
    expect(input.type).toBe(type);
    expect(input.value).toBe('test-only-password');
    expect(toggle.getAttribute('aria-label')).toBe(name);
  }
});

it('передаёт обязательность нативному полю пароля', async () => {
  const props = reactive({ modelValue: '', required: true });
  mount(props);
  expect(host.querySelector('input')!.checkValidity()).toBe(false);
  props.modelValue = 'test-only-password';
  await nextTick();
  expect(host.querySelector('input')!.checkValidity()).toBe(true);
});
