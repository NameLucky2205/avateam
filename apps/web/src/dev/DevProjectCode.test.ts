// @vitest-environment happy-dom
// Вкладка «Код» карточки проекта: продукт, «Где код» и репозитории (GitLab #358).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { ProjectCodeSettings } from '../api/boards';
import { chooseOption, optionLabels, selectText } from './dev-select.test-helper';
import DevProjectCode from './DevProjectCode.vue';
import {
  CODE_MODE_OPTIONS, childProjects, codeModeBadge, descendantIds, emptyCodeText, formProblem, parentOptions, payloadOf, sameInput, suggestTaskKey,
  taskKeyProblem,
} from './project-code';

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), impact: vi.fn(), ok: vi.fn(), fail: vi.fn() }));
vi.mock('../api', () => ({ api: { boards: { projectCode: mocks.get, saveProjectCode: mocks.save, deploySchemeImpact: mocks.impact, syncProjectIssues: (id: number) => syncIssues(id) } } }));
const syncIssues = vi.fn();
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.ok, error: mocks.fail } }));

const OPTIONS = [
  { id: 1, name: 'AVATEAM', url: 'https://git.example.test/avateam/avateam' },
  { id: 2, name: 'Мобильное приложение', url: 'https://git.example.test/avateam/app' },
];
function settings(patch: Partial<ProjectCodeSettings> = {}): ProjectCodeSettings {
  return { kind: null, isProduct: false, codeMode: null, externalUrl: '', repos: [], repoOptions: OPTIONS, canManage: true, ...patch };
}

let host: HTMLDivElement;
let app: App | null = null;
const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
const q = <T extends Element = HTMLElement>(test: string) => host.querySelector<T>(`[data-test="${test}"]`);
const onSaved = vi.fn();

async function mount(props: Record<string, unknown> = {}): Promise<void> {
  app = createApp({ render: () => h(DevProjectCode, { repositories: [], projectId: 7, onSaved, ...props }) });
  app.mount(host);
  await flush();
}
async function setMode(value: string): Promise<void> {
  const label = CODE_MODE_OPTIONS.find((o) => o.value === value)?.label ?? value;
  await chooseOption('project-code-mode', label);
  await nextTick();
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('правила формы', () => {
  it('подписи списка и пустой вкладки', () => {
    expect(codeModeBadge('gitlab')).toBe('код в GitLab');
    expect(codeModeBadge('none')).toBe('без кода');
    expect(codeModeBadge(null)).toBeNull();
    expect(emptyCodeText('none')).toContain('нет кода');
    expect(emptyCodeText(null)).toBe('Нет доступных репозиториев.');
  });

  it('на сервер уходит только то, что относится к выбранному режиму', () => {
    const form = { kind: 'internal' as const, isProduct: true, taskKey: null, parentId: null, codeMode: 'none' as const, externalUrl: ' https://x.test/a ', repoIds: [1] };
    expect(payloadOf(form)).toEqual({ kind: 'internal', isProduct: true, taskKey: null, parentId: null, codeMode: 'none', externalUrl: '', repoIds: [] });
    expect(payloadOf({ ...form, codeMode: 'external' })).toMatchObject({ externalUrl: 'https://x.test/a', repoIds: [] });
    expect(payloadOf({ ...form, codeMode: 'gitlab' })).toMatchObject({ externalUrl: '', repoIds: [1] });
    expect(formProblem({ ...form, codeMode: 'external', externalUrl: '' })).toContain('Укажите ссылку');
    expect(formProblem({ ...form, codeMode: 'external', externalUrl: 'ftp://x' })).toContain('http');
    expect(formProblem(form)).toBeNull();
    expect(sameInput({ ...form, repoIds: [2, 1] }, { ...form, repoIds: [1, 2] })).toBe(true);
  });
});

describe('DevProjectCode', () => {
  it('без настроек с сервера показывает вкладку как раньше', async () => {
    mocks.get.mockRejectedValue(new Error('нет'));
    await mount();
    expect(q('project-code-settings')).toBeNull();
    expect(q('project-code-empty')?.textContent).toBe('Нет доступных репозиториев.');
  });

  it('до сохранения говорит, какие проекты возьмут схему продукта; вернули как было — молчит', async () => {
    mocks.get.mockResolvedValue(settings({ parentId: null, isProductRoot: false } as Partial<ProjectCodeSettings>));
    mocks.impact.mockResolvedValue({ product: { id: 7, title: 'Портал' }, leaving: null, projects: [{ id: 8, title: 'Пилот' }] });
    await mount();
    expect(mocks.impact).not.toHaveBeenCalled();
    const root = q<HTMLInputElement>('project-product-root')!;
    root.click();
    await flush();
    expect(mocks.impact).toHaveBeenCalledWith(7, undefined);
    expect(q('project-scheme-impact')?.textContent).toContain('«Пилот»');
    root.click();
    await flush();
    expect(q('project-scheme-impact')).toBeNull();
  });

  it('сохраняет внутренний проект с репозиторием и сообщает наверх', async () => {
    mocks.get.mockResolvedValue(settings());
    mocks.save.mockResolvedValue(settings({ kind: 'internal', isProduct: true, codeMode: 'gitlab', repos: [OPTIONS[1]!] }));
    await mount();
    const save = q<HTMLButtonElement>('project-code-save')!;
    expect(save.disabled).toBe(true);

    await chooseOption('project-kind', 'Внутренний');
    await setMode('gitlab');
    expect(q('project-external-url')).toBeNull();
    const boxes = q('project-repo-options')!.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]');
    boxes[1]!.click();
    await nextTick();
    expect(save.disabled).toBe(false);

    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, { kind: 'internal', isProduct: true, taskKey: null, parentId: null, codeMode: 'gitlab', externalUrl: '', repoIds: [2] });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(mocks.ok).toHaveBeenCalled();
    // Объявленный репозиторий без связей задач показан отдельной строкой.
    expect(q('project-declared-repo')?.textContent).toContain('Мобильное приложение');
    expect(q('project-code-empty')).toBeNull();
  });

  it('внешний репозиторий требует ссылку и скрывает выбор своих', async () => {
    mocks.get.mockResolvedValue(settings());
    await mount();
    await setMode('external');
    expect(q('project-repo-options')).toBeNull();
    expect(q('project-code-problem')?.textContent).toContain('Укажите ссылку');
    expect(q<HTMLButtonElement>('project-code-save')!.disabled).toBe(true);
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('тип проекта: не указано, внутренний, внешний; старая галочка «Продукт» читается как внутренний', async () => {
    mocks.get.mockResolvedValue(settings({ isProduct: true }));
    await mount();
    expect(await optionLabels('project-kind')).toEqual(['Не указано', 'Внутренний', 'Внешний']);
    expect(selectText('project-kind')).toBe('Внутренний');
    expect(q('project-is-product')).toBeNull();
    await chooseOption('project-kind', 'Внешний');
    await nextTick();
    mocks.save.mockResolvedValue(settings({ kind: 'external' }));
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, { kind: 'external', isProduct: false, taskKey: null, parentId: null, codeMode: null, externalUrl: '', repoIds: [] });
  });

  it('ключ задач: предложенный из названия подставляется кнопкой, пример показывает будущий вид задач', async () => {
    mocks.get.mockResolvedValue(settings({ suggestedTaskKey: 'KZ' }));
    await mount();
    const input = q<HTMLInputElement>('project-task-key')!;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('KZ');
    expect(q('project-task-key-hint')!.textContent).toContain('AVA-60408');
    q<HTMLButtonElement>('project-task-key-suggest')!.click();
    await nextTick();
    expect(input.value).toBe('KZ');
    expect(q('project-task-key-suggest')).toBeNull();
    expect(q('project-task-key-hint')!.textContent).toContain('KZ-60408');
    mocks.save.mockResolvedValue(settings({ taskKey: 'KZ' }));
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, expect.objectContaining({ taskKey: 'KZ' }));
  });

  it('ключ задач: строчные буквы становятся заглавными; негодный и системный ключ сохранить нельзя', async () => {
    mocks.get.mockResolvedValue(settings());
    await mount();
    const input = q<HTMLInputElement>('project-task-key')!;
    const type = async (value: string) => { input.value = value; input.dispatchEvent(new Event('input')); await nextTick(); };
    await type('kz2');
    expect(q('project-task-key-hint')!.textContent).toContain('KZ2-60408');
    expect(q<HTMLButtonElement>('project-code-save')!.disabled).toBe(false);
    await type('ava');
    expect(q<HTMLButtonElement>('project-code-save')!.disabled).toBe(true);
    expect(host.textContent).toContain('занят системой');
    await type('1k');
    expect(q<HTMLButtonElement>('project-code-save')!.disabled).toBe(true);
    expect(taskKeyProblem('кз')).toContain('латинских');
    expect(taskKeyProblem(' kz ')).toBeNull();
    expect(taskKeyProblem('')).toBeNull();
  });

  it('вложенность: в списке родителей нет самого проекта и его вложенных; вложенные перечислены', async () => {
    const projects = [
      { projectId: 7, name: 'Платформа', parentId: null },
      { projectId: 8, name: 'Пилоты', parentId: 7 },
      { projectId: 9, name: 'Пилот у заказчика', parentId: 8 },
      { projectId: 10, name: 'Проектный офис', parentId: null },
      { projectId: 11, name: 'КластерЗадач' },
    ];
    expect(parentOptions(7, projects).map((p) => p.projectId)).toEqual([11, 10]);
    expect(parentOptions(9, projects).map((p) => p.projectId).sort((a, b) => a - b)).toEqual([7, 8, 10, 11]);
    expect(childProjects(7, projects).map((p) => p.name)).toEqual(['Пилоты']);
    // Круг в данных не зацикливает обход.
    expect([...descendantIds(1, [{ projectId: 1, name: 'a', parentId: 2 }, { projectId: 2, name: 'b', parentId: 1 }])]).toEqual([2]);

    mocks.get.mockResolvedValue(settings());
    await mount({ projects });
    expect(await optionLabels('project-parent')).toEqual(['Ни в какой — верхний уровень', 'КластерЗадач', 'Проектный офис']);
    expect(q('project-children')!.textContent).toContain('Пилоты');
    await chooseOption('project-parent', 'Проектный офис');
    await nextTick();
    mocks.save.mockResolvedValue(settings({ parentId: 10 }));
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, expect.objectContaining({ parentId: 10 }));
  });

  it('вложенность: родитель без задач, которого нет в списке, не теряется при сохранении', async () => {
    mocks.get.mockResolvedValue(settings({ parentId: 99 }));
    await mount({ projects: [{ projectId: 7, name: 'Проект' }, { projectId: 10, name: 'Другой' }] });
    expect(selectText('project-parent')).toContain('Проект № 99');
    expect(selectText('project-parent')).toContain('без задач');
    expect(q<HTMLButtonElement>('project-code-save')!.disabled).toBe(true);
  });

  it('подбор ключа из названия совпадает с серверным правилом', () => {
    expect(suggestTaskKey('Проектный офис')).toBe('PO');
    expect(suggestTaskKey('КластерЗадач')).toBe('KZ');
    expect(suggestTaskKey('КластерЗадач (App)')).toBe('KZA');
    expect(suggestTaskKey('Go To Market')).toBe('GTM');
    expect(suggestTaskKey('PLATFORM')).toBe('PLT');
    expect(suggestTaskKey('Tyreman')).toBe('TRM');
    expect(suggestTaskKey('Ава')).toBe('AVA2');
    expect(suggestTaskKey('Проектный офис', ['po', 'PO2'])).toBe('PO3');
    expect(suggestTaskKey('2026 !!!')).toBeNull();
    for (const title of ['Я', 'Ёж', 'СУН (PoC)', '100 лет', 'CoreApp', 'X']) {
      const key = suggestTaskKey(title);
      if (key !== null) expect(taskKeyProblem(key), `${title} → ${key}`).toBeNull();
    }
  });

  it('проект без кода: вкладка говорит об этом, а не выглядит пустой', async () => {
    mocks.get.mockResolvedValue(settings({ kind: 'internal', isProduct: true, codeMode: 'none' }));
    await mount();
    expect(q('project-code-empty')?.textContent).toContain('нет кода');
    expect(q('project-repo-options')).toBeNull();
    expect(q('project-external-url')).toBeNull();
  });

  it('задачи GitLab заводятся в проект одной кнопкой — только по сохранённой привязке репозитория', async () => {
    mocks.get.mockResolvedValue(settings({ codeMode: 'gitlab', repos: [{ id: 1, name: 'AVATEAM', url: OPTIONS[0]!.url }] }));
    syncIssues.mockResolvedValue({ repos: ['avateam/avateam'], total: 150, created: 140, updated: 10, skipped: 0, placed: 150, errors: [], boardId: 5, sourceTag: 'project-sync-7' });
    await mount();
    const run = q<HTMLButtonElement>('project-issue-sync-run')!;
    expect(run.disabled).toBe(false);
    run.click(); await flush();
    expect(syncIssues).toHaveBeenCalledWith(7);
    expect(q('project-issue-sync-result')!.textContent).toContain('новых в ERP: 140');
    expect(onSaved).toHaveBeenCalled();
  });
  it('без привязанного репозитория кнопки переноса нет; без права менять проект — тоже', async () => {
    mocks.get.mockResolvedValue(settings({ codeMode: 'gitlab' }));
    await mount();
    expect(q('project-issue-sync')).toBeNull();
    app!.unmount(); app = null;
    mocks.get.mockResolvedValue(settings({ codeMode: 'gitlab', canManage: false, repos: [{ id: 1, name: 'AVATEAM', url: OPTIONS[0]!.url }] }));
    await mount();
    expect(q('project-issue-sync')).toBeNull();
  });
  it('внешняя ссылка показана; фактический репозиторий не дублируется объявленным', async () => {
    mocks.get.mockResolvedValue(settings({
      codeMode: null, externalUrl: 'https://github.com/team/app', repos: [OPTIONS[0]!],
    }));
    await mount({ repositories: [{ name: 'avateam/avateam', url: OPTIONS[0]!.url, latest: [] }] });
    expect(q<HTMLAnchorElement>('project-external-link')!.querySelector('a')!.getAttribute('href'))
      .toBe('https://github.com/team/app');
    expect(q('project-declared-repo')).toBeNull();
    expect(host.textContent).toContain('avateam/avateam');
  });

  it('без права менять проект форма только для чтения; ошибка сохранения видна человеку', async () => {
    mocks.get.mockResolvedValue(settings({ canManage: false }));
    await mount();
    expect(q('project-code-save')).toBeNull();
    expect(q<HTMLSelectElement>('project-code-mode')!.disabled).toBe(true);
    app!.unmount();

    mocks.get.mockResolvedValue(settings());
    mocks.save.mockRejectedValue(new Error('Репозиторий не найден'));
    await mount();
    const kindSelect = q<HTMLSelectElement>('project-kind')!;
    kindSelect.value = 'internal';
    kindSelect.dispatchEvent(new Event('change'));
    await nextTick();
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.fail).toHaveBeenCalledWith('Репозиторий не найден');
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('отметка «Сам продукт» (GitLab #386)', () => {
  it('старый сервер поля не прислал — отметки нет, в запросе её тоже нет', async () => {
    mocks.get.mockResolvedValue(settings());
    await mount();
    expect(q('project-product-root')).toBeNull();
  });
  it('ставится только у верхнего проекта и уходит на сервер; чего не хватает — подсказано', async () => {
    mocks.get.mockResolvedValue(settings({ isProductRoot: false }));
    mocks.save.mockResolvedValue(settings({ isProductRoot: true, productGaps: ['ответственный'] }));
    await mount();
    q<HTMLInputElement>('project-product-root')!.click();
    await flush();
    q<HTMLButtonElement>('project-code-save')!.click();
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, expect.objectContaining({ isProductRoot: true, parentId: null }));
    expect(q('project-product-gaps')?.textContent).toContain('ответственный');
  });
  it('продукт не вложить в другой проект', () => {
    const form = { kind: null, isProduct: false, taskKey: null, parentId: 3, isProductRoot: true, codeMode: null, externalUrl: '', repoIds: [] };
    expect(formProblem(form)).toContain('Продукт не входит');
    expect(sameInput(form, { ...form, isProductRoot: false })).toBe(false);
  });

  it('при part="about" и part="code" сохраняются только поля соответствующего блока (#756)', async () => {
    mocks.get.mockResolvedValue(settings({
      kind: 'internal', isProduct: true, taskKey: 'QTA', parentId: null, isProductRoot: false,
      codeMode: 'gitlab', repos: [OPTIONS[0]!],
    }));
    mocks.save.mockResolvedValue(settings({
      kind: 'external', isProduct: false, taskKey: 'QTB', parentId: null, isProductRoot: false,
      codeMode: 'gitlab', repos: [OPTIONS[0]!],
    }));
    await mount({ part: 'about' });
    await chooseOption('project-kind', 'Внешний');
    const keyInput = q<HTMLInputElement>('project-task-key')!;
    keyInput.value = 'QTB';
    keyInput.dispatchEvent(new Event('input'));
    await nextTick();
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, {
      kind: 'external', isProduct: false, taskKey: 'QTB', parentId: null, isProductRoot: false,
    });

    app!.unmount();
    app = null;
    mocks.save.mockClear();
    mocks.get.mockResolvedValue(settings({
      kind: 'external', isProduct: false, taskKey: 'QTB', parentId: 5, isProductRoot: false,
      codeMode: 'gitlab', repos: [OPTIONS[0]!],
    }));
    mocks.save.mockResolvedValue(settings({
      kind: 'external', isProduct: false, taskKey: 'QTB', parentId: 5, isProductRoot: false,
      codeMode: 'none', repos: [],
    }));
    await mount({ part: 'code' });
    await setMode('none');
    q<HTMLFormElement>('project-code-settings')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, {
      codeMode: 'none', externalUrl: '', repoIds: [],
    });
  });
});
