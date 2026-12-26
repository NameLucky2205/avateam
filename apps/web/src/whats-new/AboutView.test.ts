// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { ChangelogHistory } from '../api';
import AboutView from './AboutView.vue';

const { history } = vi.hoisted(() => ({ history: vi.fn() }));
vi.mock('../api', () => ({ api: { changelog: { history } } }));

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) { await Promise.resolve(); await nextTick(); }
};
const entry = (slug: string, section: string, kind: 'new' | 'fix', version: string | null) =>
  ({ slug, section, kind, text: `Текст ${slug}`, deployedAt: '2026-11-21T17:55:00Z', version });

let app: App | null = null;
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; });

async function mount(data: ChangelogHistory | Error): Promise<HTMLElement> {
  if (data instanceof Error) history.mockRejectedValue(data); else history.mockResolvedValue(data);
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp(AboutView);
  app.mount(host);
  await flush();
  return host;
}

// Жалоба владельца 21.11.2026: «Все версии» не вели на страницу о программе,
// и прошлых версий с тем, что в них дорабатывали, видно не было.
describe('страница «О программе»', () => {
  it('текущая версия, обновления после неё и прошлые версии с разделами', async () => {
    const current = { version: '0.0.5', releasedAt: '2026-11-21T17:55:11Z' };
    const host = await mount({
      current,
      releases: [
        { ...current, entries: [entry('mail-hold', 'Почта', 'new', '0.0.5')] },
        { version: '0.0.4', releasedAt: '2026-10-10T00:00:00Z', entries: [entry('docs-home', 'Договоры и документы', 'new', '0.0.4')] },
        { version: '0.0.3', releasedAt: '2026-09-01T00:00:00Z', entries: [] },
      ],
      pending: [entry('about-page', 'Общее', 'new', null)],
    });
    const text = host.textContent ?? '';
    expect(text).toContain('Team ERP · версия 0.0.5');
    expect(text).toContain('Обновления после версии 0.0.5');
    expect(text).toContain('Версия 0.0.4');
    expect(text).toContain('Текст docs-home');
    expect(text).toContain('Договоры и документы');
    expect(text).not.toContain('Версия 0.0.3'); // о ней нечего сказать
    expect(text.indexOf('Версия 0.0.5')).toBeLessThan(text.indexOf('Версия 0.0.4'));
  });

  it('сервер не ответил — понятная ошибка и «Обновить», а не пустая страница', async () => {
    const host = await mount(new Error('Нет связи с сервером'));
    expect(host.textContent).toContain('Нет связи с сервером');
    expect(host.textContent).toContain('Обновить');
  });
});
