// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import { UI_KIT_MANIFEST } from '@avateam/design-kit';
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

describe('UI-Kit v2.3 Showcase (#view=ui-kit)', () => {
  it('рендерит витрину с версией 2.3.0, переключением тем/плотности, баннерами и реестром компонентов', async () => {
    app = createApp({ render: () => h(UiKitShowcaseView) });
    app.mount(host);

    expect(host.textContent).toContain('Team ERP UI-Kit');
    expect(host.textContent).toContain(`v${UI_KIT_MANIFEST.version}`);
    expect(host.querySelectorAll('[data-tone]').length).toBeGreaterThanOrEqual(5);
    expect(host.textContent).toContain('ButtonGroup');
    expect(host.textContent).toContain('SegmentedControl');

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
});
