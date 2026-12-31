// @vitest-environment happy-dom
// Шапка карточки проекта (GitLab #372): тип, ключ, «в составе», заказчик, описание.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DevProjectHeader from './DevProjectHeader.vue';

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), ok: vi.fn(), fail: vi.fn(), upload: vi.fn(), unlogo: vi.fn(), search: vi.fn(), confirmAction: vi.fn() }));
vi.mock('../api', () => ({ api: { searchRecords: mocks.search, boards: {
  projectCode: mocks.get, saveProjectCode: mocks.save, uploadProjectLogo: mocks.upload, removeProjectLogo: mocks.unlogo,
} } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.ok, error: mocks.fail } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));

let app: App | null = null;
let host: HTMLElement;
let onSaved: ReturnType<typeof vi.fn<() => void>>;
const flush = async () => { await nextTick(); await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
const q = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-test="${id}"]`);
const code = (patch: Record<string, unknown> = {}) => ({
  kind: null, isProduct: false, taskKey: null, parentId: null, summary: '', customer: '',
  codeMode: null, externalUrl: '', repos: [], ...patch,
});
function mount(props: Record<string, unknown> = {}): void {
  app = createApp({ render: () => h(DevProjectHeader, { projectId: 7, name: 'Пилот Плюс', onSaved, ...props }) });
  app.mount(host);
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  onSaved = vi.fn<() => void>();
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.confirmAction.mockResolvedValue(true);
});
afterEach(() => { app?.unmount(); app = null; host.remove(); });

describe('шапка карточки проекта', () => {
  it('показывает значок, тип, ключ, родителя, заказчика и описание', () => {
    mount({
      code: code({ kind: 'external', taskKey: 'PP', parentId: 5, summary: 'Пилот у заказчика.\nТри месяца.', customer: 'ООО Ромашка' }),
      projects: [{ projectId: 5, name: 'Платформа' }],
    });
    expect(q('project-header-badge')!.textContent).toBe('ПП');
    expect(q('project-header-kind')!.textContent).toBe('Внешний');
    expect(q('project-header-key')!.textContent).toBe('PP');
    expect(q('project-header-parent')!.textContent).toContain('Платформа');
    expect(q('project-header-customer')!.textContent).toContain('ООО Ромашка');
    expect(q('project-header-summary')!.textContent).toContain('Три месяца');
    expect(q('project-header-edit')!.textContent).toBe('Изменить');
  });

  it('пустой проект и старый сервер: только значок и «Добавить описание»; скрытый родитель не показан', () => {
    mount({ code: code({ parentId: 99 }), projects: [] });
    for (const id of ['kind', 'key', 'parent', 'customer', 'summary']) expect(q(`project-header-${id}`)).toBeNull();
    expect(q('project-header-edit')!.textContent).toBe('Добавить описание');
    app!.unmount();
    mount({ code: { isProduct: true, codeMode: null, externalUrl: '', repos: [] } });
    expect(q('project-header-kind')!.textContent).toBe('Внутренний');
  });

  it('сохраняет описание и заказчика, не трогая тип, ключ и вложенность', async () => {
    mocks.get.mockResolvedValue({ ...code({ kind: 'external', taskKey: 'PP', parentId: 5, codeMode: 'none' }), repoOptions: [], canManage: true });
    mocks.save.mockResolvedValue({});
    mount({ code: code({ kind: 'external', taskKey: 'PP', parentId: 5 }) });
    q<HTMLButtonElement>('project-header-edit')!.click();
    await flush();
    const text = q<HTMLTextAreaElement>('project-header-summary-input')!;
    text.value = '  Пилот у заказчика  '; text.dispatchEvent(new Event('input'));
    const who = q<HTMLInputElement>('project-header-customer-input')!;
    who.value = ' ООО Ромашка '; who.dispatchEvent(new Event('input'));
    await nextTick();
    q<HTMLFormElement>('project-header-form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, {
      summary: 'Пилот у заказчика', customer: 'ООО Ромашка',
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(q('project-header-form')).toBeNull();
  });

  it('сохранение описания не отправляет тип, ключ задач, родителя, режим кода и репозитории (#756)', async () => {
    mocks.get.mockResolvedValue({
      ...code({
        kind: 'internal', isProduct: true, taskKey: 'QTA', parentId: null, isProductRoot: true,
        codeMode: 'gitlab', repos: [{ id: 3, name: 'Repo', url: 'https://git.test/r' }],
      }),
      repoOptions: [], canManage: true,
    });
    mocks.save.mockResolvedValue({});
    mount({ code: code({ kind: 'internal', taskKey: 'QTA' }) });
    q<HTMLButtonElement>('project-header-edit')!.click();
    await flush();

    const text = q<HTMLTextAreaElement>('project-header-summary-input')!;
    text.value = 'Обновлённое описание';
    text.dispatchEvent(new Event('input'));
    await nextTick();
    q<HTMLFormElement>('project-header-form')!.dispatchEvent(new Event('submit'));
    await flush();

    expect(mocks.save).toHaveBeenCalledTimes(1);
    const payload = mocks.save.mock.calls[0]![1] as Record<string, unknown>;
    expect(payload).toEqual({ summary: 'Обновлённое описание', customer: '' });
    for (const forbidden of ['kind', 'isProduct', 'taskKey', 'parentId', 'isProductRoot', 'codeMode', 'externalUrl', 'repoIds']) {
      expect(forbidden in payload).toBe(false);
    }
  });

  it('без права менять проект форма не открывается; ошибка сохранения видна, форма остаётся', async () => {
    mocks.get.mockResolvedValue({ ...code(), repoOptions: [], canManage: false });
    mount({ code: code() });
    q<HTMLButtonElement>('project-header-edit')!.click();
    await flush();
    expect(q('project-header-form')).toBeNull();
    expect(mocks.fail).toHaveBeenCalledWith('Нет права менять этот проект');

    mocks.get.mockResolvedValue({ ...code(), repoOptions: [], canManage: true });
    mocks.save.mockRejectedValue(new Error('Нет связи'));
    q<HTMLButtonElement>('project-header-edit')!.click();
    await flush();
    q<HTMLFormElement>('project-header-form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.fail).toHaveBeenLastCalledWith('Нет связи');
    expect(q('project-header-form')).not.toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
    q<HTMLButtonElement>('project-header-cancel')!.click();
    await nextTick();
    expect(q('project-header-form')).toBeNull();
  });

  it('логотип: картинка вместо значка из букв; без логотипа — значок', () => {
    mount({ code: code({ logoUrl: '/api/projects/7/logo?v=abc' }) });
    expect(q<HTMLImageElement>('project-header-logo')!.getAttribute('src')).toBe('/api/projects/7/logo?v=abc');
    expect(q('project-header-badge')).toBeNull();
    app!.unmount();
    mount({ code: code() });
    expect(q('project-header-logo')).toBeNull();
    expect(q('project-header-badge')).not.toBeNull();
  });

  it('логотип загружается при выборе файла и убирается кнопкой; слишком большой файл не уходит', async () => {
    mocks.get.mockResolvedValue({ ...code(), canManage: true });
    mocks.upload.mockResolvedValue({ logoUrl: '/api/projects/7/logo?v=new' });
    mocks.unlogo.mockResolvedValue({ logoUrl: null });
    mount({ code: code() });
    q('project-header-edit')!.click();
    await flush();
    const input = q<HTMLInputElement>('project-header-logo-input')!;
    const pick = async (file: File) => {
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new Event('change'));
      await flush();
    };
    const big = new File(['x'], 'big.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 6 * 1024 * 1024 });
    await pick(big);
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.fail).toHaveBeenCalledWith('Логотип должен быть не больше 5 МБ');

    const file = new File(['x'], 'logo.png', { type: 'image/png' });
    await pick(file);
    expect(mocks.upload).toHaveBeenCalledWith(7, file);
    expect(q<HTMLImageElement>('project-header-logo')!.getAttribute('src')).toBe('/api/projects/7/logo?v=new');
    expect(onSaved).toHaveBeenCalledTimes(1);

    q('project-header-logo-remove')!.click();
    await flush();
    expect(mocks.unlogo).toHaveBeenCalledWith(7);
    expect(q('project-header-logo')).toBeNull();
    expect(q('project-header-badge')).not.toBeNull();
  });

  it('заказчик как связь: показывает кликабельную ссылку на контрагента и сохраняет выбор из справочника', async () => {
    mount({ code: code({ customerRecord: { id: 42, title: 'ООО Ромашка' }, customer: 'старый текст' }) });
    const link = q<HTMLAnchorElement>('project-header-customer-link')!;
    expect(link.textContent).toBe('ООО Ромашка');
    expect(link.getAttribute('href')).toContain('42');
    expect(q('project-header-edit')!.textContent).toBe('Изменить');

    // Снятие связи с контрагентом отправляет customerId: null.
    mocks.get.mockResolvedValue({ ...code({ customerRecord: { id: 42, title: 'ООО Ромашка' } }), repoOptions: [], canManage: true });
    mocks.save.mockResolvedValue({});
    q<HTMLButtonElement>('project-header-edit')!.click();
    await flush();
    expect(q('project-header-customer-input')).toBeNull();
    const removeBtn = [...q('project-header-customer-picker')!.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent?.trim() === 'Убрать')!;
    removeBtn.click();
    await nextTick();
    expect(q('project-header-customer-input')).not.toBeNull();
    q<HTMLFormElement>('project-header-form')!.dispatchEvent(new Event('submit'));
    await flush();
    expect(mocks.save).toHaveBeenCalledWith(7, expect.objectContaining({ customerId: null, customer: '' }));
  });
});
