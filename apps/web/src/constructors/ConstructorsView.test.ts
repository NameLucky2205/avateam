// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

vi.mock('../http', () => ({ req: vi.fn() }));
vi.mock('./FieldConstructor.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { __esModule: true, default: defineComponent({ props: ['objectTypeKey'], setup: (p) => () => h('div', { 'data-fc': p.objectTypeKey }) }) };
});

import { req } from '../http';
import ConstructorsView from './ConstructorsView.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(req).mockResolvedValue([
    { id: 1, key: 'task', name: 'Задача', base: 'task' },
    { id: 2, key: 'deal', name: 'Сделка', base: 'task' },
  ]);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  host = undefined;
});

describe('ConstructorsView', () => {
  it('запрашивает /api/object-types?includeAll=1, чтобы администратор видел все типы объектов', async () => {
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(ConstructorsView) });
    app.mount(host);
    await flush();

    expect(req).toHaveBeenCalledWith('/api/object-types?includeAll=1');
  });
});
