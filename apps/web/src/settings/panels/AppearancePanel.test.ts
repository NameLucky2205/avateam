// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { DENSITY_STORAGE_KEY, initDensity, setDensity } from '../density';

vi.mock('../../ui-prefs', () => ({ saveUiPrefs: vi.fn() }));

const { default: AppearancePanel } = await import('./AppearancePanel.vue');

let app: App | undefined;
let host: HTMLDivElement | undefined;

async function mount(): Promise<HTMLDivElement> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(AppearancePanel);
  app.mount(host);
  await nextTick();
  return host;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-density');
  setDensity('comfortable');
  localStorage.clear();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
});

describe('AppearancePanel — плотность интерфейса [data-density]', () => {
  it('переключает плотность «Обычная / Компактная», выставляет data-density на <html> и сохраняет в localStorage', async () => {
    const root = await mount();
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');

    const radios = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const comfortable = radios.find((b) => b.textContent?.trim() === 'Обычная');
    const compact = radios.find((b) => b.textContent?.trim() === 'Компактная');
    expect(comfortable?.getAttribute('aria-checked')).toBe('true');
    expect(compact?.getAttribute('aria-checked')).toBe('false');

    compact!.click();
    await nextTick();

    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(localStorage.getItem(DENSITY_STORAGE_KEY)).toBe('compact');
    expect(compact!.getAttribute('aria-checked')).toBe('true');
    expect(comfortable!.getAttribute('aria-checked')).toBe('false');

    comfortable!.click();
    await nextTick();

    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');
    expect(localStorage.getItem(DENSITY_STORAGE_KEY)).toBe('comfortable');
  });

  it('восстанавливает сохранённую компактную плотность из localStorage при инициализации', async () => {
    localStorage.setItem(DENSITY_STORAGE_KEY, 'compact');
    document.documentElement.removeAttribute('data-density');

    expect(initDensity()).toBe('compact');
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');

    const root = await mount();
    const compact = [...root.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
      .find((b) => b.textContent?.trim() === 'Компактная');
    expect(compact?.getAttribute('aria-checked')).toBe('true');
  });
});
