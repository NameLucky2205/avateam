// @vitest-environment happy-dom
// Диалог доступа к странице вики (GitLab #194, жучки №238, №243).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import WikiAccessDialog from './WikiAccessDialog.vue';
import { chooseOption, selectTrigger } from './dev-select.test-helper';

const mocks = vi.hoisted(() => ({
  wikiAccess: vi.fn(), setWikiAccess: vi.fn(), users: vi.fn(), teams: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  boards: { wikiAccess: mocks.wikiAccess, setWikiAccess: mocks.setWikiAccess },
  users: mocks.users, teams: mocks.teams,
} }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/dialog', () => {
  const pass = { template: '<div><slot /></div>' };
  return { Dialog: { props: ['open'], template: '<div v-if="open"><slot /></div>' }, DialogContent: pass, DialogDescription: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass };
});

let app: App; let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
async function mount(onSaved = vi.fn()) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(WikiAccessDialog, { open: true, pageId: 33, pageTitle: 'Проект', isFolder: true, onSaved }) });
  app.mount(host); await flush();
  return onSaved;
}
afterEach(() => { app?.unmount(); host?.remove(); vi.clearAllMocks(); });

const base = { mode: 'all', owner: { id: 7, name: 'Сергей' }, grants: [], inheritedFrom: null, canManage: true };
const people = [
  { id: 7, login: 'ivan', name: 'Сергей', kind: 'staff', status: 'active', type: 'user', role: 'admin' },
  { id: 8, login: 'slava', name: 'Вячеслав', kind: 'staff', status: 'active', type: 'user', role: 'member' },
];

describe('диалог доступа к странице вики', () => {
  it('автор закрывает папку и выдаёт сотруднику правку: на сервер уходит режим и список', async () => {
    mocks.wikiAccess.mockResolvedValue(base);
    mocks.users.mockResolvedValue(people);
    mocks.teams.mockResolvedValue([{ id: 10, name: 'Разработка', isDefault: false, memberCount: 3 }]);
    mocks.setWikiAccess.mockImplementation(async (_id: number, body: unknown) => ({ ...base, ...(body as object), grants: [] }));
    const onSaved = await mount();

    expect(host.textContent).toContain('Автор: Сергей');
    // Автора в кандидатах нет; команда и другой сотрудник — есть.
    const options = [...host.querySelectorAll<HTMLButtonElement>('li > button')].map((b) => b.textContent ?? '');
    expect(options.some((t) => t.includes('Разработка'))).toBe(true);
    expect(options.some((t) => t.includes('Вячеслав'))).toBe(true);
    expect(options.some((t) => t.includes('Сергей'))).toBe(false);

    host.querySelector<HTMLInputElement>('input[value="restricted"]')!.click();
    [...host.querySelectorAll<HTMLButtonElement>('li > button')].find((b) => b.textContent?.includes('Вячеслав'))!.click();
    await nextTick();
    await chooseOption('wiki-access-level', 'Правка');
    expect(host.querySelector('[data-test="wiki-access-summary"]')!.textContent).toContain('перечисленные ниже');

    [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Сохранить')!.click();
    await flush();
    expect(mocks.setWikiAccess).toHaveBeenCalledWith(33, { mode: 'restricted', grants: [{ userId: 8, level: 'edit' }] });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('читатель видит список, но не меняет его: нет поиска, нет «Сохранить», справочники не запрашиваются', async () => {
    mocks.wikiAccess.mockResolvedValue({ ...base, mode: 'restricted', canManage: false,
      grants: [{ kind: 'team', id: 10, name: 'Разработка', level: 'view' }], inheritedFrom: { id: 5, title: 'Отдел' } });
    await mount();
    expect(host.textContent).toContain('Разработка');
    expect(host.textContent).toContain('Папка «Отдел» выше закрыта списком');
    expect(host.querySelector('input[type="search"]')).toBeNull();
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Сохранить')).toBe(false);
    expect(selectTrigger('wiki-access-level').disabled).toBe(true);
    expect(mocks.users).not.toHaveBeenCalled();
  });

  it('ошибка загрузки показана с повтором', async () => {
    mocks.wikiAccess.mockRejectedValueOnce(new Error('Страница не найдена'));
    await mount();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Страница не найдена');
  });
});
