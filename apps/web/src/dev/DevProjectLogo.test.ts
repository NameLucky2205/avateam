// @vitest-environment happy-dom
// Логотип проекта в списках и переключателе (GitLab #372): картинка и безопасный откат на букву/точку.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import DevProjectLogo from './DevProjectLogo.vue';

let app: App | null = null;
let host: HTMLElement;
const q = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-test="${id}"]`);

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { app?.unmount(); app = null; host.remove(); });

describe('DevProjectLogo (#372)', () => {
  it('показывает логотип, при ошибке загрузки откатывается на букву и восстанавливается при новом URL', async () => {
    const logoUrl = ref<string | null>('/api/projects/7/logo?v=one');
    app = createApp(defineComponent({
      setup: () => () => h(DevProjectLogo, { name: 'Team ERP', logoUrl: logoUrl.value, variant: 'letter' }),
    }));
    app.mount(host);
    expect(q<HTMLImageElement>('logo-img')!.getAttribute('src')).toBe('/api/projects/7/logo?v=one');
    expect(q('logo-badge')).toBeNull();

    q<HTMLImageElement>('logo-img')!.dispatchEvent(new Event('error'));
    await nextTick();
    expect(q('logo-img')).toBeNull();
    expect(q('logo-badge')!.textContent).toBe('T');

    logoUrl.value = '/api/projects/7/logo?v=two';
    await nextTick();
    expect(q<HTMLImageElement>('logo-img')!.getAttribute('src')).toBe('/api/projects/7/logo?v=two');
  });

  it('вариант dot без логотипа рисует цветную точку, вариант tiny — ничего', () => {
    app = createApp({ render: () => h(DevProjectLogo, { name: 'Пилот', logoUrl: null, variant: 'dot' }) });
    app.mount(host);
    expect(q('logo-dot')).not.toBeNull();
    expect(q('logo-img')).toBeNull();
    app.unmount();

    app = createApp({ render: () => h(DevProjectLogo, { name: 'Пилот', logoUrl: null, variant: 'tiny' }) });
    app.mount(host);
    expect(host.children).toHaveLength(0);
  });
});
