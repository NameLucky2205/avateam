// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { UI_KIT_MANIFEST } from '@avateam/design-kit';
import { toast } from '@/components/ui/sonner';
import { initTheme, isHighContrast } from '@/theme';
import UiKitShowcaseView from './UiKitShowcaseView.vue';

let app: App | null = null;
let host: HTMLElement;

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove('dark', 'hc');
  document.documentElement.removeAttribute('data-density');
  initTheme();
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.documentElement.classList.remove('dark', 'hc');
  document.documentElement.removeAttribute('data-density');
});

describe('UI-Kit v2.4 Showcase (#view=ui-kit)', () => {
  it('рендерит витрину с динамической версией 2.4.0, переключением тем/плотности, баннерами и реестром всех 25 компонентов', async () => {
    app = createApp({ render: () => h(UiKitShowcaseView) });
    app.mount(host);

    expect(UI_KIT_MANIFEST.version).toBe('2.4.0');
    expect(UI_KIT_MANIFEST.components.length).toBe(25);
    expect(host.textContent).toContain('Team ERP UI-Kit');
    expect(host.textContent).toContain(`v${UI_KIT_MANIFEST.version}`);
    expect(host.querySelectorAll('[data-tone]').length).toBeGreaterThanOrEqual(6);
    expect(host.textContent).toContain('ButtonGroup');
    expect(host.textContent).toContain('SegmentedControl');
    expect(host.textContent).toContain('Switch');

    // Переключение плотности и темы в витрине работает как временный предпросмотр без записи в localStorage
    const compactBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Компактная',
    );
    const hcBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Контраст',
    );
    expect(compactBtn).toBeDefined();
    expect(hcBtn).toBeDefined();
    compactBtn!.click();
    hcBtn!.click();
    await nextTick();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.documentElement.getAttribute('data-density')).toBe('compact');
    expect(document.documentElement.classList.contains('hc')).toBe(true);
    expect(isHighContrast.value).toBe(true);
    expect(localStorage.getItem('avateam-density')).toBeNull();
    expect(localStorage.getItem('avateam-hc')).toBeNull();

    // При уходе с витрины исходные тема и плотность автоматически восстанавливаются (включая реальный MutationObserver после initTheme)
    app.unmount();
    app = null;
    await new Promise((r) => setTimeout(r, 0));
    expect(document.documentElement.getAttribute('data-density')).toBe('comfortable');
    expect(document.documentElement.classList.contains('hc')).toBe(false);
    expect(isHighContrast.value).toBe(false);
  });

  it('показывает Toolbar variant="selection" при выборе строки в ERP-демо', async () => {
    app = createApp({ render: () => h(UiKitShowcaseView) });
    app.mount(host);

    expect(host.querySelector('[data-test="erp-demo-selection-toolbar"]')).toBeNull();
    const rowCheckbox = host.querySelector<HTMLButtonElement>('button[aria-label="Выбрать ДОГ-418"]');
    expect(rowCheckbox).not.toBeNull();
    rowCheckbox!.click();
    await nextTick();

    const selectionBar = host.querySelector<HTMLElement>('[data-test="erp-demo-selection-toolbar"]');
    expect(selectionBar).not.toBeNull();
    expect(selectionBar?.dataset.toolbarVariant).toBe('selection');
    expect(selectionBar?.textContent).toContain('Выбрано: 1');
  });

  it('выравнивает SegmentedControl до size="sm" в ERP-демо и значках и не вкладывает карточку в карточку', () => {
    app = createApp({ render: () => h(UiKitShowcaseView) });
    app.mount(host);

    const statusSeg = host.querySelector<HTMLElement>('[aria-label="Фильтр по статусу"]');
    const iconSeg = host.querySelector<HTMLElement>('[aria-label="Стиль значков"]');
    expect(statusSeg?.dataset.size).toBe('sm');
    expect(iconSeg?.dataset.size).toBe('sm');

    const tableWrap = host.querySelector<HTMLElement>('[data-test="erp-demo-table-wrap"]');
    expect(tableWrap).not.toBeNull();
    expect(tableWrap?.className).not.toContain('bg-surface-card');
    expect(tableWrap?.className).not.toContain('rounded-');
  });

  it('демонстрирует живые примитивы Switch, Select, Textarea, Label, Progress, dismissible Banner, Toaster, Tabs, Dialog, Sheet, Popover, Tooltip, Avatar и Separator', async () => {
    const infoSpy = vi.spyOn(toast, 'info').mockImplementation(() => '' as never);
    const successSpy = vi.spyOn(toast, 'success').mockImplementation(() => '' as never);
    const warningSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '' as never);
    const errorSpy = vi.spyOn(toast, 'error').mockImplementation(() => '' as never);

    try {
      app = createApp({ render: () => h(UiKitShowcaseView) });
      app.mount(host);
      await nextTick();

      // Switch (default, sm, disabled)
      const defaultSwitch = host.querySelector<HTMLButtonElement>('[data-test="uikit-switch-default"]');
      const smSwitch = host.querySelector<HTMLButtonElement>('[data-test="uikit-switch-sm"]');
      const disabledSwitch = host.querySelector<HTMLButtonElement>('[data-test="uikit-switch-disabled"]');
      expect(defaultSwitch?.getAttribute('role')).toBe('switch');
      expect(defaultSwitch?.getAttribute('aria-checked')).toBe('true');
      expect(smSwitch?.getAttribute('data-size')).toBe('sm');
      expect(disabledSwitch?.disabled).toBe(true);

      defaultSwitch!.click();
      await nextTick();
      expect(defaultSwitch?.getAttribute('aria-checked')).toBe('false');
      expect(host.querySelector('[data-test="uikit-switch-status"]')?.textContent?.trim()).toBe('Выкл');

      // Select, Textarea, Label
      expect(host.querySelector('[data-test="uikit-demo-select"]')).not.toBeNull();
      expect(host.querySelector('[data-test="uikit-demo-textarea"]')).not.toBeNull();
      expect(host.querySelector('label[for="uikit-switch-default"]')).not.toBeNull();

      // Progress interactive increment
      expect(host.querySelector('[data-test="uikit-progress-value"]')?.textContent).toBe('65%');
      host.querySelector<HTMLButtonElement>('[data-test="uikit-progress-inc"]')!.click();
      await nextTick();
      expect(host.querySelector('[data-test="uikit-progress-value"]')?.textContent).toBe('75%');

      // Dismissible Banner + restore
      const dismissible = host.querySelector<HTMLElement>('[data-test="uikit-dismissible-banner"]');
      expect(dismissible).not.toBeNull();
      dismissible!.querySelector<HTMLButtonElement>('button')!.click();
      await nextTick();
      expect(host.querySelector('[data-test="uikit-dismissible-banner"]')).toBeNull();
      host.querySelector<HTMLButtonElement>('[data-test="uikit-restore-banner"]')!.click();
      await nextTick();
      expect(host.querySelector('[data-test="uikit-dismissible-banner"]')).not.toBeNull();

      // Toaster (4 tones + action)
      host.querySelector<HTMLButtonElement>('[data-test="uikit-toast-info"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-test="uikit-toast-success"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-test="uikit-toast-warning"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-test="uikit-toast-error"]')!.click();
      host.querySelector<HTMLButtonElement>('[data-test="uikit-toast-action"]')!.click();
      expect(infoSpy).toHaveBeenCalledTimes(2);
      expect(successSpy).toHaveBeenCalledTimes(1);
      expect(warningSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);

      // Tabs, Popover trigger, Tooltip trigger, Avatar, Separator
      expect(host.querySelector('[data-test="uikit-demo-tabs"] [role="tablist"]')).not.toBeNull();
      expect(host.querySelector('[data-test="uikit-open-popover"]')).not.toBeNull();
      expect(host.querySelector('[data-test="uikit-tooltip-trigger"]')).not.toBeNull();
      expect(host.querySelectorAll('[data-test="uikit-demo-avatars"] > span').length).toBeGreaterThanOrEqual(6);
      expect(host.querySelector('[data-test="uikit-demo-separator"] [role="none"], [data-test="uikit-demo-separator"] [data-orientation="vertical"]')).not.toBeNull();

      // Dialog live open
      host.querySelector<HTMLButtonElement>('[data-test="uikit-open-dialog"]')!.click();
      await nextTick();
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Подтверждение действия');
      document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label], [role="dialog"] button')?.click();

      // Sheet live open
      host.querySelector<HTMLButtonElement>('[data-test="uikit-open-sheet"]')!.click();
      await nextTick();
      expect(document.body.textContent).toContain('Боковая панель (Sheet)');
    } finally {
      infoSpy.mockRestore();
      successSpy.mockRestore();
      warningSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
