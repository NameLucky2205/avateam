// @vitest-environment happy-dom
// Схема выкладки на вкладке «Код» карточки проекта (GitLab #383).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { DeployScheme, DeploySchemeSettings } from '../api/boards';
import DevDeployScheme from './DevDeployScheme.vue';
import { addStage, impactText, schemeProblem, templateScheme, unseenEnvironments } from './deploy-scheme';

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), take: vi.fn(), ok: vi.fn(), fail: vi.fn() }));
vi.mock('../api', () => ({ api: { boards: { deployScheme: mocks.get, saveDeployScheme: mocks.save, takeProductScheme: mocks.take } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.ok, error: mocks.fail } }));

const REPOS = [{ id: 1, name: 'backend', defaultBranch: 'main' }, { id: 2, name: 'frontend', defaultBranch: 'main' }];
const SEEN = [{ repoId: 2, environment: 'development/front', branch: 'dev', lastAt: null }];
const SCHEME: DeployScheme = {
  enabled: true, reviewOn: 'merged',
  stages: [
    { id: 11, name: 'Тест', kind: 'test', targets: [{ repoId: null, branch: 'test', environment: 'staging' }] },
    { id: 12, name: 'Прод', kind: 'prod', targets: [{ repoId: null, branch: 'main', environment: 'production' }] },
  ],
};
const settings = (over: Partial<DeploySchemeSettings> = {}): DeploySchemeSettings => ({ scheme: null, repos: REPOS.slice(0, 1), seen: [], canManage: true, ...over });

let host: HTMLDivElement;
let app: App | null = null;
const q = <T extends Element = HTMLElement>(test: string) => host.querySelector<T>(`[data-test="${test}"]`);
const all = <T extends Element = HTMLElement>(test: string) => [...host.querySelectorAll<T>(`[data-test="${test}"]`)];
const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
async function mount(): Promise<void> {
  app = createApp({ render: () => h(DevDeployScheme, { projectId: 7 }) });
  app.mount(host);
  await flush();
}
async function click(test: string): Promise<void> { q<HTMLButtonElement>(test)!.click(); await flush(); }
async function type(el: HTMLInputElement, value: string): Promise<void> { el.value = value; el.dispatchEvent(new Event('input')); await nextTick(); }

beforeEach(() => { vi.clearAllMocks(); host = document.createElement('div'); document.body.appendChild(host); });
afterEach(() => { app?.unmount(); app = null; host.remove(); });

describe('правила формы', () => {
  it('заготовки: прод из основной ветки, тест — из того, что GitLab уже присылал', () => {
    expect(templateScheme('prod', { repos: REPOS, seen: [] }).stages.map((s) => [s.name, s.targets[0]!.branch, s.targets[0]!.environment]))
      .toEqual([['Прод', 'main', 'production']]);
    expect(templateScheme('test-prod', { repos: REPOS, seen: SEEN }).stages.map((s) => [s.kind, s.targets[0]!.branch, s.targets[0]!.environment]))
      .toEqual([['test', 'dev', 'development/front'], ['prod', 'main', 'production']]);
  });

  it('новый этап встаёт перед продом', () => {
    expect(addStage(SCHEME.stages).map((s) => s.kind)).toEqual(['test', 'preprod', 'prod']);
  });

  it('говорит, чего не хватает, и какие окружения GitLab ещё не присылал', () => {
    expect(schemeProblem(SCHEME)).toBeNull();
    expect(schemeProblem({ ...SCHEME, stages: [] })).toContain('хотя бы один');
    expect(schemeProblem({ ...SCHEME, enabled: false, stages: [] })).toBeNull();
    expect(schemeProblem({ ...SCHEME, stages: [...SCHEME.stages].reverse() })).toContain('последний');
    expect(schemeProblem({ ...SCHEME, stages: addStage(SCHEME.stages) })).toContain('ветку и окружение');
    expect(unseenEnvironments(SCHEME, [{ repoId: 1, environment: 'Production', branch: 'main', lastAt: null }])).toEqual(['staging']);
  });
});

describe('DevDeployScheme', () => {
  it('без своей схемы не обещает общих правил и заводит её из заготовки', async () => {
    mocks.get.mockResolvedValue(settings());
    mocks.save.mockImplementation(async (_id: number, scheme: DeployScheme) => settings({ scheme }));
    await mount();
    expect(q('deploy-scheme-empty')?.textContent).toContain('Своей схемы нет');
    expect(host.textContent).not.toMatch(/общи|продукт|любую ветку/);
    await click('deploy-scheme-prod');
    expect(all('deploy-stage')).toHaveLength(1);
    expect(q('deploy-scheme-unseen')?.textContent).toContain('production');
    await click('deploy-scheme-save');
    expect(mocks.save).toHaveBeenCalledWith(7, expect.objectContaining({ enabled: true, reviewOn: 'merged' }));
    expect(mocks.ok).toHaveBeenCalled();
    expect(q<HTMLButtonElement>('deploy-scheme-save')!.disabled).toBe(true);
  });

  it('своя ветка и окружение для второго репозитория', async () => {
    mocks.get.mockResolvedValue(settings({ scheme: SCHEME, repos: REPOS }));
    mocks.save.mockImplementation(async (_id: number, scheme: DeployScheme) => settings({ scheme, repos: REPOS }));
    await mount();
    await click('target-add');
    expect(q('deploy-scheme-problem')?.textContent).toContain('ветку и окружение');
    expect(q<HTMLButtonElement>('deploy-scheme-save')!.disabled).toBe(true);
    await type(all<HTMLInputElement>('target-branch')[1]!, 'dev');
    await type(all<HTMLInputElement>('target-environment')[1]!, 'development/front');
    await click('deploy-scheme-save');
    expect(mocks.save.mock.calls[0]![1].stages[0]).toMatchObject({
      id: 11, targets: [{ repoId: null, branch: 'test' }, { repoId: 1, branch: 'dev', environment: 'development/front' }],
    });
  });

  it('схема продукта: этапы видны и не правятся; «Завести свою» копирует их без чужих репозиториев и номеров', async () => {
    const theirs: DeployScheme = { ...SCHEME, stages: SCHEME.stages.map((s) => ({ ...s, targets: [...s.targets, { repoId: 99, branch: 'чужая', environment: 'чужое' }] })) };
    mocks.get.mockResolvedValue(settings({ productScheme: theirs, product: { id: 3, title: 'Портал' }, parentProduct: { id: 3, title: 'Портал' }, mismatch: null }));
    mocks.save.mockImplementation(async (_id: number, scheme: DeployScheme) => settings({ scheme, parentProduct: { id: 3, title: 'Портал' }, mismatch: null }));
    await mount();
    expect(q('deploy-scheme-product')?.textContent).toContain('Схема взята у продукта «Портал»');
    expect(all('product-stage').map((x) => x.textContent)).toEqual([expect.stringContaining('staging'), expect.stringContaining('production')]);
    expect(host.textContent).not.toContain('чуж');
    expect(q('product-review')?.textContent).toContain('MR влит в ветку этапа «Тест»');
    expect(q('deploy-scheme-save')).toBeNull();

    await click('deploy-scheme-own');
    await click('deploy-scheme-save');
    const sent = mocks.save.mock.calls[0]![1];
    expect(sent).toMatchObject({ enabled: true, useProduct: false });
    expect(sent.stages.map((s: { id: unknown; targets: unknown[] }) => [s.id, s.targets.length])).toEqual([[null, 1], [null, 1]]);
    expect(q('deploy-scheme-take')?.textContent).toContain('Портал');
  });

  it('«Брать у продукта» возвращает схему продукта; своя отложена и доступна снова', async () => {
    const parentProduct = { id: 3, title: 'Портал' };
    mocks.get.mockResolvedValue(settings({ scheme: SCHEME, parentProduct, mismatch: null }));
    mocks.take.mockResolvedValue(settings({ scheme: { ...SCHEME, enabled: false }, productScheme: SCHEME, product: parentProduct, parentProduct, mismatch: null }));
    await mount();
    await click('deploy-scheme-take');
    expect(mocks.take).toHaveBeenCalledWith(7);
    expect(q('deploy-scheme-own')?.textContent).toBe('Вернуть свою');
    await click('deploy-scheme-own');
    expect(q('deploy-scheme-enabled')!.getAttribute('aria-checked')).toBe('true');
    await click('deploy-scheme-cancel');
    expect(q('deploy-scheme-product')).not.toBeNull();
  });

  it('схема продукта не подходит — сказано, какой репозиторий не описан; у продукта видно, кто берёт его схему', async () => {
    mocks.get.mockResolvedValue(settings({ repos: REPOS, parentProduct: { id: 3, title: 'Портал' }, mismatch: { reason: 'uncovered', repoIds: [2] } }));
    await mount();
    expect(q('deploy-scheme-mismatch')?.textContent).toContain('Не хватает: frontend');
    app!.unmount();
    mocks.get.mockResolvedValue(settings({ scheme: SCHEME, heirs: [{ id: 8, title: 'Пилот' }] }));
    await mount();
    expect(q('deploy-scheme-heirs')?.textContent).toContain('«Пилот». Показаны доступные вам проекты.');
    expect(q('deploy-scheme-take')).toBeNull();
  });

  it('предупреждение до сохранения: кто возьмёт схему, кто вернётся к общим правилам; список не назван полным', () => {
    const portal = { id: 3, title: 'Портал' };
    const projects = [{ id: 8, title: 'Пилот' }];
    expect(impactText({ product: portal, leaving: null, projects }, 'mark')).toMatch(/«Портал» возьмут.*«Пилот»\. Показаны доступные вам проекты/);
    expect(impactText({ product: portal, leaving: null, projects }, 'unmark')).toContain('вернутся к общим правилам');
    expect(impactText({ product: null, leaving: portal, projects }, 'move')).toContain('перестанут брать');
    expect(impactText({ product: null, leaving: null, projects }, 'move')).toBeNull();
    expect(impactText({ product: portal, leaving: null, projects: [] }, 'mark')).toBeNull();
  });

  it('выключенная схема хранит этапы; отмена возвращает сохранённое', async () => {
    mocks.get.mockResolvedValue(settings({ scheme: SCHEME }));
    await mount();
    await click('deploy-scheme-enabled');
    expect(q('deploy-scheme-off')).not.toBeNull();
    expect(all('deploy-stage')).toHaveLength(2);
    await click('deploy-scheme-cancel');
    expect(q('deploy-scheme-enabled')!.getAttribute('aria-checked')).toBe('true');
  });

  it('без права менять всё видно, но кнопок нет', async () => {
    mocks.get.mockResolvedValue(settings({ scheme: SCHEME, canManage: false }));
    await mount();
    expect(all('deploy-stage')).toHaveLength(2);
    expect(q('deploy-scheme-save')).toBeNull();
    expect(q<HTMLInputElement>('stage-name')!.disabled).toBe(true);
  });

  it('отказ сервера показывает его текст и не теряет введённое', async () => {
    mocks.get.mockResolvedValue(settings());
    mocks.save.mockRejectedValue(new Error('Схему уже изменили в другом окне — обновите страницу'));
    await mount();
    await click('deploy-scheme-test-prod');
    await click('deploy-scheme-save');
    expect(mocks.fail).toHaveBeenCalledWith('Схему уже изменили в другом окне — обновите страницу');
    expect(all('deploy-stage')).toHaveLength(2);
  });

  it('старый сервер без схемы — блока просто нет', async () => {
    mocks.get.mockRejectedValue(new Error('404'));
    await mount();
    expect(q('deploy-scheme')).toBeNull();
  });
});
