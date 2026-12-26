// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import ProjectDocuments from './ProjectDocuments.vue';
import DevProjects from './DevProjects.vue';
import { chooseOption, optionLabels } from './dev-select.test-helper';

const boards = vi.hoisted(() => ({ projectAnalytics: vi.fn(), projectDetail: vi.fn() }));
vi.mock('../api', () => ({ api: { boards } }));
vi.mock('./DevProjectUpdatesPanel.vue', () => ({ default: { template: '<span />' } }));
vi.mock('./DevProjectHistoryPanel.vue', () => ({ default: { template: '<span />' } }));
vi.mock('./DevExportMenu.vue', () => ({ default: { template: '<span />' } }));

const mocks = vi.hoisted(() => ({
  recordWikiMentions: vi.fn(), projectDocumentAccess: vi.fn(), createProjectDocument: vi.fn(),
}));
vi.mock('../api/kb', () => ({ kbApi: mocks }));

const page = { pageId: 55, title: 'Выпуск', linkKind: 'manual', space: 'wiki', kind: 'page' };
let app: App;
const root = document.createElement('div');

async function settle() {
  await Promise.resolve();
  await nextTick();
}

async function mount(taskId?: number, canCreate = true) {
  mocks.projectDocumentAccess.mockResolvedValue({ canCreateDocument: true });
  mocks.recordWikiMentions.mockResolvedValue([
    page, { ...page, pageId: 56, linkKind: 'mention' }, { ...page, pageId: 57, space: 'helpdesk' },
    { ...page, pageId: 58, kind: 'folder' },
  ]);
  document.body.appendChild(root);
  app = createApp(() => h(ProjectDocuments, { projectId: 11, taskId, canCreate }));
  app.mount(root);
  await settle();
  await vi.waitFor(() => expect(root.textContent).not.toContain('Загружаем документы'));
}

afterEach(() => {
  app.unmount();
  root.remove();
  vi.resetAllMocks();
});

describe('Документы в обзоре проекта и в задаче', () => {
  it.each([true, false])('сохраняет документы и право создания выбранного проекта (%s) при позднем ответе', async (canCreateDocument) => {
    const projects = [11, 12].map(projectId => ({
      projectId, canCreateDocument: projectId === 12 ? canCreateDocument : !canCreateDocument,
      name: 'Проект ' + projectId, tasks: { total: 1, open: 1, closed: 0, overdue: 0 },
      people: { minutes: 0 }, agents: { minutes: 0 }, tokensIn: 0, tokensOut: 0, tokensCached: 0,
      activity: [], weeks: [], performers: [],
    }));
    let finish!: (value: unknown) => void;
    boards.projectAnalytics.mockResolvedValue(projects);
    boards.projectDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(projects[1]);
    mocks.recordWikiMentions.mockResolvedValue([page]);
    document.body.appendChild(root);
    app = createApp(DevProjects);
    app.mount(root);
    await vi.waitFor(() => expect(boards.projectDetail).toHaveBeenCalledWith(11, 12));
    root.querySelectorAll<HTMLTableRowElement>('tbody tr')[1]!.click();
    await vi.waitFor(() => expect(mocks.recordWikiMentions).toHaveBeenCalledWith(12));
    finish(projects[0]);
    await settle();
    expect(mocks.recordWikiMentions.mock.calls).toEqual([[12]]);
    expect(root.querySelector('a[href$="#view=dev&wiki=55"]')).toBeTruthy();
    expect(Boolean(root.querySelector('[data-test="document-open"]'))).toBe(canCreateDocument);
  });

  it('показывает только привязанные статьи вики и не предлагает создание при чтении', async () => {
    await mount(undefined, false);
    expect(mocks.recordWikiMentions).toHaveBeenCalledWith(11);
    expect(root.querySelectorAll('a')).toHaveLength(1);
    expect(root.querySelector('a')?.href).toContain('#view=dev&wiki=55');
    expect(root.querySelector('[data-test="document-open"]')).toBeNull();
  });

  it('предлагает три шаблона, отмена не создаёт пустой документ', async () => {
    await mount();
    root.querySelector<HTMLButtonElement>('[data-test="document-open"]')!.click();
    await nextTick();
    expect(await optionLabels('document-template')).toEqual(['Техническое задание', 'Решение', 'Ретроспектива']);
    expect(root.querySelector<HTMLButtonElement>('[data-test="document-save"]')!.disabled).toBe(true);
    root.querySelector<HTMLButtonElement>('[data-test="document-cancel"]')!.click();
    await nextTick();
    expect(root.querySelector('input')).toBeNull();
    expect(mocks.createProjectDocument).not.toHaveBeenCalled();
  });

  it('исполнителю задачи с ролью наблюдателя проекта оставляет только чтение', async () => {
    mocks.projectDocumentAccess.mockResolvedValueOnce({ canCreateDocument: false });
    await mount(20);
    expect(mocks.projectDocumentAccess).toHaveBeenCalledWith(11);
    expect(root.querySelector('a')?.href).toContain('#view=dev&wiki=55');
    expect(root.querySelector('[data-test="document-open"]')).toBeNull();
    expect(boards.projectDetail).not.toHaveBeenCalled();
  });

  it('при ошибке проверки проекта сохраняет доступные статьи без кнопки создания', async () => {
    mocks.projectDocumentAccess.mockRejectedValueOnce(new Error('Ошибка проверки прав'));
    await mount(20);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Ошибка проверки прав');
    expect(root.querySelector('a')?.href).toContain('#view=dev&wiki=55');
    expect(root.querySelector('[data-test="document-open"]')).toBeNull();
  });

  it('наблюдателю задачи не запрашивает право создания в проекте', async () => {
    await mount(20, false);
    expect(mocks.projectDocumentAccess).not.toHaveBeenCalled();
    expect(root.querySelector('[data-test="document-open"]')).toBeNull();
  });

  it('из задачи передаёт обе ссылки и открывает доступ к созданной статье', async () => {
    mocks.createProjectDocument.mockResolvedValue({ id: 61, title: 'Итоги' });
    await mount(20);
    expect(mocks.recordWikiMentions).toHaveBeenCalledWith(20);
    root.querySelector<HTMLButtonElement>('[data-test="document-open"]')!.click();
    await nextTick();
    const input = root.querySelector('input')!;
    input.value = '  Итоги ';
    input.dispatchEvent(new Event('input'));
    await chooseOption('document-template', 'Ретроспектива');
    await nextTick();
    const submit = root.querySelector<HTMLButtonElement>('[data-test="document-save"]')!;
    submit.click();
    submit.click();
    await settle();
    expect(mocks.createProjectDocument).toHaveBeenCalledTimes(1);
    expect(mocks.createProjectDocument).toHaveBeenCalledWith({ projectId: 11, taskId: 20, title: 'Итоги', template: 'retro' });
    expect(root.querySelector('a')?.href).toContain('#view=dev&wiki=61');
    expect(root.querySelector('a')?.textContent).toContain('Итоги');
  });

  it('оставляет название для повторной попытки после ошибки', async () => {
    mocks.createProjectDocument.mockRejectedValue(new Error('Проект не найден'));
    await mount();
    root.querySelector<HTMLButtonElement>('[data-test="document-open"]')!.click();
    await nextTick();
    const input = root.querySelector('input')!;
    input.value = 'Решение';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    root.querySelector<HTMLButtonElement>('[data-test="document-save"]')!.click();
    await settle();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Проект не найден');
    expect(root.querySelector('input')?.value).toBe('Решение');
  });
});
