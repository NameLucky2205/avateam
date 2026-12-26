// @vitest-environment happy-dom
// Экран «Код и выкладка» (GitLab #394): что видно, куда ведут кнопки, что в пустых состояниях.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { CodePath } from '../api/dev-code';
import { codePath, NOW } from './code-path.fixture';

const { read, attachCommit, projectDetail, record, user } = vi.hoisted(() => ({
  read: vi.fn(), attachCommit: vi.fn(), projectDetail: vi.fn(), record: vi.fn(), user: { value: { id: 1, isStaff: true } },
}));
vi.mock('../api', () => ({ api: { devCode: { read }, attachCommit, record, boards: { projectDetail, projectCode: vi.fn() }, searchRecords: vi.fn() } }));
vi.mock('../auth', () => ({ currentUser: user }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const { default: DevCodeView } = await import('./DevCodeView.vue');

let app: App | null = null;
let host: HTMLDivElement;
const on = { onOpenRecord: vi.fn(), onOpenSettings: vi.fn(), onProjectNamed: vi.fn() };
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
async function mount(path: CodePath | Error): Promise<void> {
  if (path instanceof Error) read.mockRejectedValue(path); else read.mockResolvedValue(path);
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(DevCodeView, { projectId: 7, ...on });
  app.mount(host);
  await flush();
}
const find = <T extends HTMLElement = HTMLElement>(test: string): T | null => document.querySelector<T>(`[data-test="${test}"]`);
const button = (label: string, root: ParentNode = document): HTMLButtonElement =>
  [...root.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(label))!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  user.value = { id: 1, isStaff: true };
});
afterEach(() => { app?.unmount(); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('путь кода', () => {
  it('шаги, списки с задачами, схема, показатели и связь', async () => {
    await mount(codePath());
    expect(read).toHaveBeenCalledWith(7);
    expect(on.onProjectNamed).toHaveBeenCalledWith(7, 'Учебный портал');
    expect(find('code-steps')!.children).toHaveLength(5);
    expect(find('code-subtitle')!.textContent).toContain('ветки → ревью → сборка → тест → прод');
    expect(find('code-branches')!.textContent).toContain('EDU-102 Напоминание');
    expect(find('code-branches')!.textContent).toContain('заблокирована: 1');
    expect(find('code-waiting-11')!.textContent).toContain('Тёмная тема писем');
    expect(find('code-history')!.textContent).toContain('откат');
    expect(find('code-scheme')!.textContent).toContain('ветка main → окружение production');
    expect(find('code-link')!.textContent).toContain('Последнее событие: 6 мин назад');
    find('code-branches')!.querySelector<HTMLButtonElement>('[data-test="code-task"]')!.click();
    expect(on.onOpenRecord).toHaveBeenCalledWith(102);
  });

  it('из строки об ошибках в журнал ведёт ссылка, но только тому, кому журнал открыт (#403)', async () => {
    const path = codePath();
    path.link = { ...path.link!, failed: 33 };
    await mount(path);
    expect(find('code-link')!.textContent).toContain('Не разобрано из-за ошибки: 33');
    expect(find('code-link-journal')).toBeNull();
    app!.unmount(); host.remove();
    user.value = { id: 1, isStaff: true, role: 'admin' } as typeof user.value;
    await mount(path);
    expect(find('code-link-journal')!.getAttribute('href')).toBe('#view=settings&s=git-repos');
  });

  it('кнопок «Выложить» и «Откатить» нет: экран только показывает', async () => {
    await mount(codePath());
    expect([...host.querySelectorAll('button')].some((b) => /выложить|откатить/i.test(b.textContent!))).toBe(false);
  });

  it('длинный список свёрнут до пяти строк и раскрывается', async () => {
    const one = codePath().branches.items[1]!;
    await mount(codePath({ branches: { total: 300, items: Array.from({ length: 12 }, (_, i) => ({ ...one, name: `feature/${i}` })) } }));
    const list = find('code-branches')!;
    expect(list.querySelectorAll('[data-test="code-row"]')).toHaveLength(5);
    button('Показать ещё 7', list).click();
    await flush();
    expect(list.querySelectorAll('[data-test="code-row"]')).toHaveLength(12);
    expect(list.textContent).toContain('ещё 288 в список не поместились');
  });

  it('коммиты по задачам читаются, только когда их раскрыли', async () => {
    projectDetail.mockResolvedValue({ repositories: [{ name: 'team/app', url: 'https://git.example.com/team/app', latest: [{ kind: 'mr', ref: '!214', url: 'https://git.example.com/x' }] }] });
    await mount(codePath());
    expect(projectDetail).not.toHaveBeenCalled();
    const details = host.querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await flush();
    expect(projectDetail).toHaveBeenCalledWith(7);
    expect(details.textContent).toContain('!214');
  });
});

describe('привязка', () => {
  it('код без задачи привязывается последним коммитом, и экран перечитывается', async () => {
    attachCommit.mockResolvedValue([]);
    await mount(codePath());
    find('code-branches')!.querySelector<HTMLButtonElement>('[data-test="code-bind"]')!.click();
    await flush();
    const input = find<HTMLInputElement>('code-bind-number')!;
    input.value = 'EDU-102';
    input.dispatchEvent(new Event('input'));
    await flush();
    find('code-bind-submit')!.click();
    await flush();
    expect(attachCommit).toHaveBeenCalledWith(102, { url: 'https://git.example.com/team/app/-/commit/1111111', title: 'импорт' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(find('code-bind-number')).toBeNull();
  });

  it('сервер отказал — причина в окне, окно не закрылось', async () => {
    attachCommit.mockRejectedValue(new Error('Запись не найдена'));
    await mount(codePath());
    host.querySelector<HTMLButtonElement>('[data-test="code-bind"]')!.click();
    await flush();
    const input = find<HTMLInputElement>('code-bind-number')!;
    input.value = '5';
    input.dispatchEvent(new Event('input'));
    await flush();
    find('code-bind-submit')!.click();
    await flush();
    expect(find('code-bind-number')!.closest('form')!.textContent).toContain('Запись не найдена');
  });
});

describe('чего-то не хватает', () => {
  it('нет репозитория — сказано, и есть дорога в настройки', async () => {
    await mount(codePath({ repos: [], stages: [], scheme: 'none' }));
    expect(find('code-steps')).toBeNull();
    button('Настройки: код', find('code-missing')!).click();
    expect(on.onOpenSettings).toHaveBeenCalledWith('code');
  });

  it('код снаружи — ссылка на него; опасный адрес ссылкой не станет', async () => {
    await mount(codePath({ repos: [], codeMode: 'external', externalUrl: 'https://code.example.com/x' }));
    expect(find('code-missing')!.querySelector('a')!.href).toBe('https://code.example.com/x');
    app!.unmount();
    host.remove();
    await mount(codePath({ repos: [], codeMode: 'external', externalUrl: 'javascript:alert(1)' }));
    expect(find('code-missing')!.querySelector('a')).toBeNull();
  });

  it('нет схемы — шаги до сборки и ссылка в «Окружения и выкладка»; выключена — так и сказано', async () => {
    await mount(codePath({ scheme: 'none', stages: [] }));
    expect(find('code-steps')!.children).toHaveLength(3);
    button('Настройки: окружения', find('code-no-scheme')!).click();
    expect(on.onOpenSettings).toHaveBeenCalledWith('deploy');
    app!.unmount();
    host.remove();
    await mount(codePath({ scheme: 'off', stages: [], canManage: false }));
    expect(find('code-no-scheme')!.textContent).toContain('выключена');
    expect(find('code-no-scheme')!.querySelector('button')).toBeNull();
  });

  it('схема продукта — названа, чья; своя — строки нет; без схемы экран не говорит, по каким правилам живут задачи', async () => {
    await mount(codePath({ schemeProduct: { id: 3, title: 'Портал' } }));
    expect(find('code-scheme-product')!.textContent).toBe('Схема взята у продукта «Портал».');
    expect(find('code-scheme')!.querySelector('button')!.textContent).toBe('Настройки');
    app!.unmount();
    host.remove();
    await mount(codePath());
    expect(find('code-scheme-product')).toBeNull();
    app!.unmount();
    host.remove();
    await mount(codePath({ scheme: 'none', stages: [] }));
    expect(find('code-no-scheme')!.textContent).toContain('Своей схемы выкладки нет');
    expect(find('code-no-scheme')!.textContent).not.toMatch(/продукт|правил/);
  });

  it('внешнему участнику — без истории, показателей, связи и настроек', async () => {
    user.value = { id: 2, isStaff: false };
    await mount(codePath({ canManage: false, history: null, stats: null, link: null }));
    for (const test of ['code-history', 'code-stats', 'code-link', 'code-scheme', 'code-open-scheme']) expect(find(test)).toBeNull();
    expect(host.querySelector('details')).toBeNull();
  });

  it('сбой — с причиной и повтором', async () => {
    await mount(new Error('Проект не найден'));
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Проект не найден');
    read.mockResolvedValue(codePath());
    button('Повторить').click();
    await flush();
    expect(find('code-steps')).not.toBeNull();
  });
});
