// @vitest-environment happy-dom
// Тесты отчёта по релизам «Что сломали / Что починили» и полей «Итог / Найдено в / Исправлено в» (GitLab #332).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ReleaseReport } from '../api';
import { chooseOption } from './dev-select.test-helper';

const mocks = vi.hoisted(() => ({
  report: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    devReleases: {
      report: mocks.report,
    },
  },
}));

vi.mock('./DevExportMenu.vue', () => ({
  default: {
    props: ['endpoint', 'params', 'cards', 'disabled'],
    setup: (props: { cards?: { id: number }[] }) => () => h('output', JSON.stringify({
      ...props, cards: props.cards?.map(c => c.id),
    })),
  },
}));

import DevReleaseReport from './DevReleaseReport.vue';
import DevTaskResolutionFields from './DevTaskResolutionFields.vue';

const sampleReport: ReleaseReport = {
  selectedRelease: null,
  releases: [
    { name: 'v0.13.0', milestoneId: 10, dueAt: '2026-12-20T00:00:00.000Z', foundCount: 1, fixedCount: 0 },
    { name: 'v0.13.1', milestoneId: 11, dueAt: null, foundCount: 0, fixedCount: 1 },
  ],
  broken: [
    {
      id: 61201, key: 'AVA-61201', title: 'Падает экспорт CSV',
      statusKey: 'in_progress', statusName: 'В работе', statusActive: true,
      resolution: null, priority: 1,
      foundInRelease: 'v0.13.0', fixedInRelease: null,
      projectId: 1, projectName: 'Платформа',
    },
  ],
  fixed: [
    {
      id: 61202, key: 'AVA-61202', title: 'Починен редирект OAuth',
      statusKey: 'done', statusName: 'Выполнена', statusActive: false,
      resolution: 'done', priority: 2,
      foundInRelease: null, fixedInRelease: 'v0.13.1',
      projectId: 1, projectName: 'Платформа',
    },
  ],
  resolutions: { done: 1, wont_do: 0, duplicate: 1, cannot_reproduce: 0, unset: 1 },
};

const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.report.mockResolvedValue(sampleReport);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('DevReleaseReport (#332)', () => {
  it.each(['foundCount', 'fixedCount'] as const)('блокирует неполную выгрузку по %s до выбора меньшего релиза', async (count) => {
    const releases = sampleReport.releases.map((release, index) => index ? release : { ...release, [count]: 501 });
    mocks.report.mockResolvedValueOnce({ ...sampleReport, releases });
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(DevReleaseReport) });
    app.mount(host);
    await flush();
    const settings = () => JSON.parse(host.querySelector('output')!.textContent!);
    expect(settings().disabled).toBe(true);
    expect(host.querySelector('[data-test="release-export-warning"]')?.textContent).toContain(
      count === 'foundCount' ? '1 из 501' : '1 из 502',
    );
    mocks.report.mockResolvedValueOnce({ ...sampleReport, releases, selectedRelease: 'v0.13.1', broken: [] });
    await chooseOption('release-select', 'v0.13.1 (сломали: 0, починили: 1)');
    await flush();
    expect(settings()).toMatchObject({ cards: [61202], disabled: false });
    expect(host.querySelector('[data-test="release-export-warning"]')).toBeNull();
  });

  it('не выгружает прежние карточки во время запроса и после его запоздалого завершения', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(DevReleaseReport, { projectId: 7 }) });
    app.mount(host);
    await flush();
    let finish!: (value: ReleaseReport) => void;
    mocks.report.mockReturnValueOnce(new Promise<ReleaseReport>(resolve => { finish = resolve; }));
    const settings = () => JSON.parse(host.querySelector('output')!.textContent!);
    await chooseOption('release-select', 'v0.13.0 (сломали: 1, починили: 0)');
    await flush();
    expect(settings().disabled).toBe(true);
    mocks.report.mockResolvedValueOnce({ ...sampleReport, broken: [] });
    await chooseOption('release-select', 'v0.13.1 (сломали: 0, починили: 1)');
    await flush();
    finish(sampleReport);
    await flush();
    expect(settings()).toMatchObject({ cards: [61202], params: { release: 'v0.13.1', projectId: 7 }, disabled: false });
  });

  it('отображает сводку итогов, «Что сломали / Что починили», фильтрует по релизу и открывает карточку', async () => {
    const opened: number[] = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h(DevReleaseReport, { onOpenRecord: (id: number) => opened.push(id) }),
    });
    app.mount(host);
    await flush();

    expect(mocks.report).toHaveBeenCalledWith({ release: null, projectId: null });
    expect(host.querySelector('[data-test="resolution-count-done"]')?.textContent).toContain('Сделано:');
    expect(host.querySelector('[data-test="resolution-count-done"]')?.textContent).toContain('1');
    expect(host.querySelector('[data-test="resolution-count-duplicate"]')?.textContent).toContain('1');

    const brokenSec = host.querySelector('[data-test="release-broken-section"]')!;
    const fixedSec = host.querySelector('[data-test="release-fixed-section"]')!;
    expect(brokenSec.textContent).toContain('AVA-61201');
    expect(brokenSec.textContent).toContain('Падает экспорт CSV');
    expect(fixedSec.textContent).toContain('AVA-61202');
    expect(fixedSec.textContent).toContain('Починен редирект OAuth');

    // Клик по задаче открывает её
    brokenSec.querySelector<HTMLButtonElement>('button')!.click();
    expect(opened).toEqual([61201]);

    const exportSettings = () => JSON.parse(host.querySelector('output')!.textContent!);
    expect(exportSettings().cards).toEqual([61201, 61202]);
    mocks.report.mockResolvedValueOnce({ ...sampleReport, selectedRelease: 'v0.13.0', fixed: [] });
    // Выбор релиза перезапрашивает отчёт с release='v0.13.0'
    await chooseOption('release-select', 'v0.13.0 (сломали: 1, починили: 0)');
    await flush();
    expect(mocks.report).toHaveBeenLastCalledWith({ release: 'v0.13.0', projectId: null });
    expect(exportSettings()).toMatchObject({
      endpoint: '/api/dev/export/tasks', cards: [61201], params: { release: 'v0.13.0' }, disabled: false,
    });
  });
});

describe('DevTaskResolutionFields (#332)', () => {
  it('на открытой задаче позволяет закрыть с итогом и сохранить релизы «Найдено в / Исправлено в»', async () => {
    const closedWith: string[] = [];
    const releaseChanges: Array<[string, string | null]> = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h(DevTaskResolutionFields, {
        recordId: 700,
        isClosed: false,
        resolution: null,
        foundInRelease: '',
        fixedInRelease: '',
        releaseOptions: ['v0.13.0', 'v0.13.1'],
        mayChange: true,
        mayEdit: true,
        onCloseWithResolution: (v: string) => closedWith.push(v),
        onSetRelease: (f: string, v: string | null) => releaseChanges.push([f, v]),
      }),
    });
    app.mount(host);
    await nextTick();

    await chooseOption('close-with-resolution', 'Не воспроизводится');
    await nextTick();
    expect(closedWith).toEqual(['cannot_reproduce']);

    const foundInput = host.querySelector<HTMLInputElement>('[data-test="found-in-release-input"]')!;
    foundInput.value = 'v0.13.0';
    foundInput.dispatchEvent(new Event('blur'));
    const fixedInput = host.querySelector<HTMLInputElement>('[data-test="fixed-in-release-input"]')!;
    fixedInput.value = 'v0.13.1';
    fixedInput.dispatchEvent(new Event('blur'));
    await nextTick();
    expect(releaseChanges).toEqual([
      ['foundInRelease', 'v0.13.0'],
      ['fixedInRelease', 'v0.13.1'],
    ]);
  });

  it('на закрытой задаче показывает чипы итогов и в режиме только-чтения прячет редактирование', async () => {
    const selected: string[] = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({
      render: () => h(DevTaskResolutionFields, {
        recordId: 701,
        isClosed: true,
        resolution: 'duplicate',
        foundInRelease: 'v0.13.0',
        fixedInRelease: 'v0.13.1',
        releaseOptions: [],
        mayChange: true,
        mayEdit: true,
        onSetResolution: (v: string) => selected.push(v),
      }),
    });
    app.mount(host);
    await nextTick();

    const chips = [...host.querySelectorAll<HTMLButtonElement>('[data-test="resolution-option"]')];
    expect(chips.map((b) => b.textContent?.trim())).toEqual([
      'Сделано', 'Не будем', 'Дубль', 'Не воспроизводится',
    ]);
    chips.find((b) => b.getAttribute('data-resolution') === 'wont_do')!.click();
    expect(selected).toEqual(['wont_do']);

    // Read-only для наблюдателя
    app.unmount();
    app = createApp({
      render: () => h(DevTaskResolutionFields, {
        recordId: 701,
        isClosed: true,
        resolution: 'duplicate',
        foundInRelease: 'v0.13.0',
        fixedInRelease: null,
        releaseOptions: [],
        mayChange: false,
        mayEdit: false,
      }),
    });
    app.mount(host);
    await nextTick();
    expect(host.querySelector('[data-test="resolution-readonly"]')?.textContent?.trim()).toBe('Дубль');
    expect(host.querySelector('[data-test="found-in-release-input"]')).toBeNull();
    expect(host.textContent).toContain('v0.13.0');
  });
});
