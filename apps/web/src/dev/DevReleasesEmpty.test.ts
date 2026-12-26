// @vitest-environment happy-dom
// На экране «Релизы» не бывает пустого места: ни пока грузится, ни без релизов, ни при ошибке (GitLab #392).
// Карточка здесь настоящая: заглушка не показала бы пустую правую половину.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Component } from 'vue';
import type { Board } from '../api';

const m = vi.hoisted(() => ({ list: vi.fn(), ofBoard: vi.fn(), tasksOf: vi.fn() }));
vi.mock('../api', () => ({ api: { devProductReleases: m } }));
vi.mock('./DevRoadmap.vue', () => ({ __esModule: true, default: { render: () => 'Сроки проектов' } }));

import { asyncScreen } from './async-screen';
import DevReleasesScreen from './DevReleasesScreen.vue';

const product = { id: 1, title: 'Портал' };
const item = { id: 1, boardId: 11, name: 'Весенний выпуск', version: '3.6', endsOn: '2026-12-30', closedAt: null, productId: 1, productName: 'Портал',
  total: 2, closed: 1, percent: 50, state: 'active', startedAt: '2026-12-01T09:00:00Z', releasedAt: null, ownerName: null, forecast: null };
const boards = [{ id: 11, projectId: 1, projectName: 'Портал', name: 'Весенний выпуск', kind: 'milestones', closedAt: null, endsOn: null, columns: [],
  release: { id: 1, version: '3.6' }, projectIsProduct: true } as unknown as Board];
const hang = (): Promise<never> => new Promise(() => {});
const fail = (): Promise<never> => Promise.reject(new Error('Сервер не ответил'));

let app: App | null = null;
let host: HTMLElement;
const errors: unknown[] = [];
async function mount(view: Component, props: Record<string, unknown> = {}): Promise<void> {
  host = document.body.appendChild(document.createElement('div'));
  app = createApp({ render: () => h(view, props) });
  app.config.errorHandler = (e) => { errors.push(e); };
  app.mount(host);
  for (let i = 0; i < 6; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); }
}
const screen = async (hash = '#view=dev&screen=roadmap'): Promise<void> => {
  history.replaceState(null, '', `/${hash}`);
  await mount(DevReleasesScreen, { projectId: 1, boards });
};
const pane = (): string => host.querySelector('[data-test="release-pane"]')?.textContent?.replace('К списку релизов', '').trim() ?? '';

beforeEach(() => {
  errors.length = 0;
  m.list.mockResolvedValue({ product, items: [item] });
  m.ofBoard.mockImplementation(hang);
  m.tasksOf.mockImplementation(hang);
});
afterEach(() => { expect(errors).toEqual([]); app?.unmount(); app = null; document.body.replaceChildren(); history.replaceState(null, '', '/'); });

it('список грузится, не пришёл или пуст — об этом сказано', async () => {
  m.list.mockImplementation(hang);
  await screen();
  expect(host.textContent).toContain('Загружаем релизы…');
  app!.unmount();
  m.list.mockImplementation(fail);
  await screen();
  expect(host.textContent).toContain('Сервер не ответил');
  expect(host.textContent).toContain('Повторить');
  app!.unmount();
  m.list.mockResolvedValue({ product, items: [] });
  await screen('#view=dev&screen=roadmap&releases=list');
  expect(pane()).toContain('Релизов пока нет');
  expect(host.querySelector('[data-test="release-pane"]')!.className).not.toContain('hidden'); // подсказка видна и на телефоне
});
it('продукт не отмечен — сказано, где отметить, и кнопка ведёт в настройки проекта с доской вех', async () => {
  m.list.mockResolvedValue({ product: null, items: [], creatable: [] });
  const plain = { ...boards[0]!, release: null, projectIsProduct: false, canManage: true } as Board;
  const opened = vi.fn();
  history.replaceState(null, '', '/#view=dev&screen=roadmap&releases=list');
  await mount(DevReleasesScreen, { projectId: null, boards: [plain], onOpenSettings: opened });
  expect(pane()).toContain('продукт ещё не отмечен');
  host.querySelector<HTMLButtonElement>('[data-test="releases-mark-product"]')!.click();
  expect(opened).toHaveBeenCalledWith(1, 'about');
  app!.unmount();
  await mount(DevReleasesScreen, { projectId: null, boards: [{ ...plain, canManage: false }] });
  expect(host.querySelector('[data-test="releases-mark-product"]')).toBeNull(); // без права — только объяснение
});
it('карточка грузится, не пришла или не видна — правая половина не пустая', async () => {
  await screen();
  expect(host.textContent).toContain('Весенний выпуск');
  expect(pane()).toBe('Загружаем релиз…');
  app!.unmount();
  m.ofBoard.mockImplementation(fail);
  await screen();
  expect(pane()).toContain('Сервер не ответил');
  app!.unmount();
  m.ofBoard.mockResolvedValue({ release: null });
  await screen();
  expect(pane()).toContain('Релиз не найден');
});
it('прежний сервер не прислал creatable — экран рисуется, просто без «Нового релиза»', async () => {
  await screen();
  expect(host.querySelector('[data-test="release-list"]')?.textContent).toContain('Весенний выпуск');
  expect(host.textContent).not.toContain('Новый релиз');
});
it('файл экрана ещё грузится или не пришёл — под вкладками не пусто', async () => {
  await mount(asyncScreen(hang, 'Загружаем релизы…'));
  expect(host.textContent).toBe('Загружаем релизы…');
  app!.unmount();
  await mount(asyncScreen(fail, 'Загружаем релизы…'));
  expect(host.textContent).toContain('Экран не загрузился');
  expect(errors.splice(0)).toHaveLength(1); // о сбое загрузки приложение сообщает само
});
