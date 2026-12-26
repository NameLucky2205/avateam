// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import OverviewNav from './OverviewNav.vue';
import { useOverview } from './use-overview';

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  localStorage.clear();
  useOverview().setNavCompact(false);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

function mountNav(): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(OverviewNav) });
  app.mount(host);
  return host;
}

describe('OverviewNav', () => {
  it('переключает компактный режим «Виджеты» и сохраняет выбор в localStorage', async () => {
    const el = mountNav();
    await nextTick();

    expect(el.textContent).toContain('Виджеты');
    expect(el.textContent).toContain('Показатели');
    const toggle = el.querySelector<HTMLButtonElement>('[data-test="overview-nav-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    toggle.click();
    await nextTick();

    expect(localStorage.getItem('overview.navCompact')).toBe('1');
    expect(el.querySelector('aside')?.dataset.compact).toBe('true');
    expect(el.textContent).not.toContain('Показатели');
    const expandBtn = el.querySelector<HTMLButtonElement>('[data-test="overview-nav-toggle"]')!;
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');

    expandBtn.click();
    await nextTick();

    expect(localStorage.getItem('overview.navCompact')).toBe('0');
    expect(el.querySelector('aside')?.dataset.compact).toBe('false');
    expect(el.textContent).toContain('Показатели');
  });
});
