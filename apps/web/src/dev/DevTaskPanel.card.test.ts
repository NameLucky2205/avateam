// @vitest-environment happy-dom
// GitLab #337: карточка задачи пересобрана без потерь — редкие действия шапки
// в меню «…», все размещения видны, подсказка по ⓘ, связи выше, путь до прода
// секцией, «Агент» свёрнут, пока пусто. Опись — docs/modules/dev/task-card.md.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApp, h, nextTick, type App, type VNode } from 'vue';
import { chooseOption, selectText } from './dev-select.test-helper';
import DevTaskPanel from './DevTaskPanel.vue';
import * as confirmDialog from '@/lib/confirm-dialog';

const { createRecord, users, record, updateRecord, recordLinks, recordTokens, recordGit, exportRecord, deleteRecord, requestDeletion, openHistory, recordAttachments, deleteRecordAttachment, downloadAttachment, fileBlob, uploadRecordImage, addComment } = vi.hoisted(() => ({
  createRecord: vi.fn(), users: vi.fn().mockResolvedValue([]),
  record: vi.fn(), updateRecord: vi.fn(), recordLinks: vi.fn(), recordTokens: vi.fn(), recordGit: vi.fn(),
  exportRecord: vi.fn(), deleteRecord: vi.fn(), requestDeletion: vi.fn(), openHistory: vi.fn(),
  recordAttachments: vi.fn().mockResolvedValue([]), deleteRecordAttachment: vi.fn(), downloadAttachment: vi.fn(),
  fileBlob: vi.fn(), uploadRecordImage: vi.fn(), addComment: vi.fn(),
}));
vi.mock('../api', () => ({ api: {
  record, updateRecord, recordLinks, recordTokens, recordGit, exportRecord, deleteRecord, requestDeletion,
  recordChildren: vi.fn().mockResolvedValue([]), recordAttachments, deleteRecordAttachment, downloadAttachment,
  fileBlob, uploadRecordImage, addComment,
  recordChanges: vi.fn().mockResolvedValue([]), createRecord, users,
  boards: { list: vi.fn().mockResolvedValue([]) },
} }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref({ id: 1, role: 'admin', name: 'Виктор', login: 'v', isStaff: true }) }));
vi.mock('../tags', () => ({ tagStyle: () => ({}) }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: { template: '<div data-test="editor" />' } }));
vi.mock('../records/RecordLinks.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPresence.vue', async () => {
  const { defineComponent, h: hh } = await import('vue');
  return { default: defineComponent({
    props: { recordId: { type: Number, required: true }, compact: Boolean },
    setup(props, { expose }) {
      expose({ openHistory });
      return () => hh('div', { 'data-presence': props.compact ? 'compact' : 'full' });
    },
  }) };
});
// Меню на reka-ui рисует пункты в портале и только после указателя; здесь
// проверяем состав и действия пунктов, а не саму механику выпадения.
vi.mock('@/components/ui/dropdown-menu', () => {
  const pass = (tag: string, attrs: Record<string, string> = {}) => ({
    inheritAttrs: false,
    render(this: { $slots: { default?: () => VNode[] }; $attrs: Record<string, unknown> }) { return h(tag, { ...attrs, ...this.$attrs }, this.$slots.default?.()); },
  });
  return {
    DropdownMenu: pass('div'), DropdownMenuTrigger: pass('div'), DropdownMenuContent: pass('div', { 'data-test': 'menu' }),
    DropdownMenuItem: pass('button', { type: 'button' }), DropdownMenuLabel: pass('div'), DropdownMenuSeparator: pass('hr'),
  };
});
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const loc = (boardId: number, over: Record<string, unknown> = {}) => ({
  boardId, boardName: `Доска ${boardId}`, columnId: boardId * 10, columnName: 'К работе', isPrimary: false, projectName: 'Платформа', ...over,
});
const task = (over: Record<string, unknown> = {}) => ({
  id: 61795, title: 'SCORM отдаёт 404', data: {}, actions: [], assignees: [], statusKey: 'new', locations: [], ...over,
});
let app: App | undefined;
let host: HTMLDivElement | undefined;
let confirmSpy: MockInstance<typeof confirmDialog.openConfirmDialog> | undefined;
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };
async function mount(props: Record<string, unknown> = {}) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: 61795, ...props }) });
  app.mount(host); await flush(); await flush();
  return host;
}
const q = (sel: string) => host!.querySelector<HTMLElement>(sel);
const menuItem = (name: string) => q(`[data-test="menu"] [data-test="${name}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  record.mockResolvedValue(task());
  recordLinks.mockResolvedValue([]); recordTokens.mockResolvedValue(null); recordGit.mockResolvedValue(null);
  recordAttachments.mockResolvedValue([]);
  // Только подтверждение: restoreAllMocks снял бы и ответы api, заданные при объявлении.
  confirmSpy = vi.spyOn(confirmDialog, 'openConfirmDialog').mockResolvedValue(true);
});
afterEach(() => { app?.unmount(); app = undefined; host?.remove(); host = undefined; confirmSpy?.mockRestore(); });

describe('источник срока связанной задачи', () => {
  const syncedDueAt = '2030-12-24T14:59:00.000Z';
  it('показывает необходимость сверки при неизвестном порядке событий', async () => {
    record.mockResolvedValue(task({ dueAt: syncedDueAt,
      data: { _gitlabIssue: { deadline: { syncedDueAt, needsReview: true, conflict: true } } } }));
    await mount();
    expect(q('[data-test="deadline-source"]')?.textContent).toContain('Сверьте срок с GitLab');
  });
  it.each([
    [syncedDueAt, false, 'Срок из GitLab'],
    ['2030-12-20T14:59:00.000Z', false, 'Срок из ERP'],
    [null, true, 'Срок из ERP. В GitLab указано 2030-12-26'],
  ] as const)('показывает происхождение срока %s и расхождение %s', async (dueAt, conflict, message) => {
    record.mockResolvedValue(task({ dueAt, data: { _gitlabIssue: { deadline: { syncedDueAt, date: '2030-12-26', conflict } } } }));
    await mount();
    expect(q('[data-test="deadline-source"]')?.textContent).toBe(message);
  });
});

describe('шапка: редкие действия в меню «…», ничего не убрано', () => {
  it('в меню есть история посещений и изменений, обе выгрузки, ссылка и удаление', async () => {
    await mount();
    const names = [...host!.querySelectorAll('[data-test="menu"] [data-test^="menu-"]')].map((el) => el.getAttribute('data-test'));
    expect(names).toEqual(['menu-visits', 'menu-changes', 'menu-export-json', 'menu-export-zip', 'menu-copy-link', 'menu-delete']);
    expect(menuItem('menu-delete')?.textContent).toContain('Удалить задачу');
  });

  it('в шапке стоит ключ задачи ERP, а не старый номер из Weeek', async () => {
    record.mockResolvedValue(task({ data: { _weeekId: 4423 } }));
    await mount();
    expect(q('header [data-test="task-key"]')?.textContent?.trim()).toBe('AVA-61795');
    expect(q('header')?.textContent).not.toContain('4423');
  });

  it('присутствие стоит в строке шапки плотным видом, а «История посещений» открывает его окно', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      host = document.createElement('div'); document.body.append(host);
      app = createApp({ setup: () => () => h(DevTaskPanel, { recordId: 61795 }) });
      app.mount(host); await vi.runAllTimersAsync(); await nextTick();
      const presence = q('header [data-presence="compact"]');
      expect(presence).not.toBeNull();
      // GitLab #409: на телефоне и в узкой панели присутствие переносится на свою строку шапки и не налезает на кнопки
      expect(q('header')?.className).toContain('@container');
      expect(q('[data-test="task-header-bar"]')?.className).toContain('flex-wrap');
      expect(q('[data-test="task-header-bar"]')?.className).toContain('@2xl:flex-nowrap');
      expect(presence!.className).toContain('order-last');
      expect(presence!.className).toContain('w-full');
      expect(presence!.className).toContain('min-w-0');
      expect(presence!.className).toContain('overflow-hidden');
      expect(presence!.className).toContain('@2xl:order-none');
      expect(presence!.className).toContain('@2xl:w-auto');
      expect(q('[data-test="header-actions"]')?.className).toContain('ml-auto');
      expect(q('[data-test="header-actions"]')?.className).toContain('shrink-0');
      expect(q('[data-test="header-actions"]')?.className).toContain('@2xl:ml-0');
      menuItem('menu-visits')!.click();
      await vi.runAllTimersAsync();
      expect(openHistory).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('выгрузка из меню зовёт ту же выгрузку: JSON и архив', async () => {
    exportRecord.mockResolvedValue({ blob: new Blob(['{}']), filename: 'task.json' });
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn();
    await mount();
    menuItem('menu-export-json')!.click(); await flush();
    menuItem('menu-export-zip')!.click(); await flush();
    expect(exportRecord.mock.calls).toEqual([[61795, 'json'], [61795, 'zip']]);
  });

  it('удаление из меню спрашивает подтверждение и удаляет; отказ ничего не трогает', async () => {
    deleteRecord.mockResolvedValue(undefined);
    await mount();
    confirmSpy!.mockResolvedValueOnce(false);
    menuItem('menu-delete')!.click(); await flush();
    expect(deleteRecord).not.toHaveBeenCalled();
    menuItem('menu-delete')!.click(); await flush();
    expect(deleteRecord).toHaveBeenCalledWith(61795);
  });

  it('без права удаления пункт ставит «На удаление», а пометка остаётся видна в шапке', async () => {
    record.mockResolvedValue(task({ canDelete: false }));
    requestDeletion.mockResolvedValue({ deleteRequestedAt: '2026-12-11T10:00:00Z' });
    await mount();
    expect(q('[data-test="delete-mark"]')).toBeNull();
    expect(menuItem('menu-delete')?.textContent).toContain('Поставить на удаление');
    menuItem('menu-delete')!.click(); await flush();
    expect(requestDeletion).toHaveBeenCalledWith(61795);
    expect(deleteRecord).not.toHaveBeenCalled();
    expect(q('header [data-test="delete-mark"]')?.textContent).toContain('На удалении');
    expect(menuItem('menu-delete')?.textContent).toContain('Снять пометку');
  });

  it('тому, кому нельзя ни удалить, ни пометить, пункта удаления нет', async () => {
    record.mockResolvedValue(task({ canDelete: false, rights: { requestDelete: false } }));
    await mount();
    expect(menuItem('menu-delete')).toBeNull();
    expect(menuItem('menu-export-json')).not.toBeNull();
  });
});

describe('доски: все размещения и подсказка по ⓘ', () => {
  it('у задачи на двух досках видны обе, главное — первым и с меткой', async () => {
    record.mockResolvedValue(task({ locations: [
      loc(120, { boardName: 'Релиз 3.6.0', columnName: 'В плане', projectName: null }),
      loc(104, { boardName: 'Баги, корректировки', isPrimary: true }),
    ] }));
    await mount();
    expect(q('[data-test="placement-row"]')?.textContent).toContain('Доски · 2');
    const rows = [...host!.querySelectorAll('[data-test="placements"] li')].map((li) => ({
      where: li.getAttribute('title'),
      primary: li.textContent!.includes('главное'),
      edited: li.textContent!.includes('в полях выше'),
    }));
    expect(rows).toEqual([
      { where: 'Платформа › Баги, корректировки › К работе', primary: true, edited: true },
      { where: 'Релиз 3.6.0 › В плане', primary: false, edited: false },
    ]);
  });

  it('у задачи на одной доске списка нет и подпись прежняя', async () => {
    record.mockResolvedValue(task({ locations: [loc(104, { isPrimary: true })] }));
    await mount();
    expect(q('[data-test="placements"]')).toBeNull();
    expect(q('[data-test="placement-row"]')?.textContent).toContain('Доска и колонка');
  });

  it('«Что произойдёт» скрыто, пока не нажали ⓘ; текст тот же', async () => {
    await mount();
    expect(q('[data-test="placement-help"]')).toBeNull();
    const toggle = q('[data-test="placement-help-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click(); await nextTick();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const help = q('[data-test="placement-help"]')!.textContent!;
    expect(help).toContain('Что произойдёт: Выбор доски сразу переносит задачу в её первую колонку.');
    expect(help).toContain('Затронет:');
    expect(help).toContain('Как отменить: Выберите прежнюю доску и колонку.');
    toggle.click(); await nextTick();
    expect(q('[data-test="placement-help"]')).toBeNull();
  });
});

describe('порядок секций и связи', () => {
  const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('связи, путь до прода и агент стоят над описанием, файлы и лента — под ним', async () => {
    await mount();
    const order = ['links', 'git', 'agent'].map((name) => q(`[data-block="${name}"]`)!);
    const editor = q('[data-test="editor"]')!;
    expect(before(order[0]!, order[1]!)).toBe(true);
    expect(before(order[1]!, order[2]!)).toBe(true);
    expect(before(order[2]!, editor)).toBe(true);
    expect(before(editor, q('[data-block="files"]')!)).toBe(true);
    expect(before(q('[data-block="files"]')!, q('[data-block="feed"]')!)).toBe(true);
  });

  it('рядом со связью — статус связанной задачи; счётчик связей в ряду действий', async () => {
    recordLinks.mockResolvedValue([
      { id: 1, fromId: 61795, toId: 61983, kind: 'blocks', otherId: 61983, dir: 'out', otherTitle: 'Курс не открывается', otherTypeKey: 'task', otherStatusKey: 'new', otherStatusName: 'К работе' },
      { id: 2, fromId: 61795, toId: 61869, kind: 'rel', otherId: 61869, dir: 'out', otherTitle: 'Тест пропускается', otherTypeKey: 'task', otherStatusKey: 'done', otherStatusName: 'Готово' },
    ]);
    await mount();
    const statuses = [...host!.querySelectorAll('[data-block="links"] [data-test="panel-link-status"]')].map((el) => el.textContent?.trim());
    expect(statuses).toEqual(['К работе', 'Готово']);
    expect(q('[data-test="links-anchor"]')?.textContent).toContain('Связи · 2');
  });

  it('без связей действие в ряду остаётся «+ Связь»', async () => {
    await mount();
    expect(q('[data-test="links-anchor"]')?.textContent).toContain('+ Связь');
  });

  it('развёрнутая карточка раскладывает свойства и содержание в две колонки, узкая — нет', async () => {
    await mount({ expanded: true });
    expect(q('[data-test="card-body"]')!.className).toContain('lg:grid');
    expect(q('[data-col="props"]')!.className).toContain('lg:col-start-2');
    expect(q('[data-col="content"]')!.className).toContain('lg:col-start-1');
    app!.unmount(); host!.remove();
    await mount();
    expect(q('[data-test="card-body"]')!.className).not.toContain('lg:grid');
  });
});

describe('группа «Агент»', () => {
  it('свёрнута, пока агент не работал, и раскрывается по щелчку с теми же полями', async () => {
    await mount();
    const toggle = q('[data-test="agent-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(q('[data-test="agent-empty"]')?.textContent).toContain('не работал');
    expect(q('[data-test="agent-body"]')).toBeNull();
    toggle.click(); await nextTick();
    const body = q('[data-test="agent-body"]')!.textContent!;
    for (const label of ['Исполнял агент', 'Токены вход', 'Токены выход', 'Кэш']) expect(body).toContain(label);
  });

  it('раскрыта сама, когда агент отчитался о расходе; заходы и «Расход агентов» внутри', async () => {
    const entry = (id: number) => ({ id, agentName: 'claude-dev', tokensIn: 1000, tokensOut: 200, tokensCached: 5000, model: 'm', note: 'заход', createdAt: '2026-12-10T10:00:00Z' });
    recordTokens.mockResolvedValue({
      entries: [entry(1), entry(2)], totalIn: 2000, totalOut: 400, totalCached: 10000,
      byAgent: [{ agentId: 7, name: 'claude-dev', login: 'claude-dev', tokensIn: 2000, tokensOut: 400, tokensCached: 10000 }],
    });
    await mount();
    expect(q('[data-test="agent-toggle"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-test="agent-empty"]')).toBeNull();
    const body = q('[data-test="agent-body"]')!;
    expect(body.textContent).toContain('claude-dev');
    expect(body.textContent).toContain('заходов 2');
    expect(body.querySelector('[data-test="agent-usage"]')?.textContent).toContain('Расход агентов');
    q('[data-test="agent-toggle"]')!.click(); await nextTick();
    expect(q('[data-test="agent-body"]')).toBeNull();
  });

  it('раскрыта и тогда, когда агент виден только по коммиту', async () => {
    recordGit.mockResolvedValue({ commits: [{ sha: 'abc1234', url: null, title: 'fix', author: 'Человек', agent: 'claude-dev' }], mrs: [], branches: [] });
    await mount();
    expect(q('[data-test="agent-toggle"]')!.getAttribute('aria-expanded')).toBe('true');
    expect(q('[data-test="agent-body"]')!.textContent).toContain('claude-dev');
  });
});

describe('результат задачи без кода', () => {
  it('блок есть у любой задачи; «Путь до прода» на месте, пока проект не отмечен «кода нет»', async () => {
    await mount();
    expect(q('[data-block="results"]')!.textContent).toContain('Результат');
    expect(q('[data-test="results-empty"]')!.textContent).toContain('если результат задачи не код');
    expect(q('[data-block="git"]')).not.toBeNull();
  });

  it('проект без кода и задача без связей: «Результат» стоит вместо «Пути до прода»', async () => {
    recordGit.mockResolvedValue({ commits: [], mrs: [], branches: [], projectCodeMode: 'none' });
    await mount();
    expect(q('[data-block="git"]')).toBeNull();
    expect(q('[data-test="results-empty"]')!.textContent).toContain('у проекта нет кода');
  });

  it('проект без кода, но у задачи уже есть коммит: «Путь до прода» остаётся', async () => {
    recordGit.mockResolvedValue({
      commits: [{ sha: 'abc1234', url: null, title: 'fix', author: 'Человек', agent: null }], mrs: [], branches: [], projectCodeMode: 'none',
    });
    await mount();
    expect(q('[data-block="git"]')).not.toBeNull();
  });

  it('ссылка сохраняется в data.results', async () => {
    updateRecord.mockResolvedValue({});
    await mount();
    q('[data-test="results-add"]')!.click();
    await nextTick();
    const url = q('[data-test="results-url"]') as HTMLInputElement;
    url.value = 'figma.com/file/x';
    url.dispatchEvent(new Event('input'));
    (q('[data-test="results-form"]') as HTMLFormElement).dispatchEvent(new Event('submit'));
    await nextTick();
    expect(updateRecord).toHaveBeenCalledWith(61795, {
      data: expect.objectContaining({ results: [{ kind: 'link', url: 'https://figma.com/file/x', title: 'figma.com/file/x' }] }),
    });
  });
});

describe('путь до прода', () => {
  it('ключ, имя ветки и «+ коммит» — в одной секции с цепочкой; у задачи без кода этапы стоят прочерком', async () => {
    await mount();
    const section = q('[data-block="git"]')!;
    expect(section.textContent).toContain('Путь до прода');
    expect(section.textContent).toContain('AVA-61795');
    expect(section.textContent).toContain('feature/AVA-61795-scorm-404');
    expect([...section.querySelectorAll('button')].some((b) => b.textContent?.includes('+ коммит'))).toBe(true);
    expect([...section.querySelectorAll('[data-test="prod-path"] [data-step]')].map((el) => el.getAttribute('data-step')))
      .toEqual(['branch', 'mr', 'pipeline', 'env']);
    expect(section.querySelector('[data-test="commit-counts"]')?.textContent).toContain('коммитов: 0 · в основной ветке: 0');
    // Пустая цепочка объясняет, откуда возьмутся данные, а не молчит прочерками.
    expect(section.querySelector('[data-test="no-code-hint"]')?.textContent).toContain('AVA-61795');
  });

  it('с кодом: этапы ведут по ссылкам, все MR перечислены, коммиты сверх восьми раскрываются', async () => {
    const commits = Array.from({ length: 10 }, (_, i) => ({ sha: `c${i}`, fullSha: `full${i}`, url: `https://git/c/${i}`, title: `коммит ${i}`, author: 'A', landed: i < 3 }));
    recordGit.mockResolvedValue({
      commits,
      branches: [{ name: 'fix/AVA-61795-scorm', url: 'https://git/b', repo: 'r', at: '2026-12-10T10:00:00Z' }],
      mrs: [{ iid: 214, url: 'https://git/mr/214', title: 'SCORM 404', state: 'merged', targetBranch: 'main', repo: 'r', at: '2026-12-10T11:00:00Z' }],
      pipeline: { id: 7, status: 'failed', ref: 'main', sha: 'c0', url: 'https://git/p/7', at: '2026-12-10T12:00:00Z' },
      deliveries: [{ environment: 'production', stage: 'prod', sha: 'c0', url: 'https://git/e', deployedAt: '2026-12-10T13:00:00Z', failedSha: null, failedAt: null, failedLast: false }],
    });
    await mount();
    const section = q('[data-block="git"]')!;
    expect(section.querySelector('[data-step="mr"]')?.getAttribute('href')).toBe('https://git/mr/214');
    expect(section.querySelector('[data-test="no-code-hint"]')).toBeNull();
    expect(section.querySelector('[data-step="mr"]')?.textContent).toContain('влит');
    expect(section.querySelector('[data-step="pipeline"]')?.textContent).toContain('упал');
    expect(section.querySelector('[data-step="env-production"]')?.textContent).toContain('выложено');
    expect(section.querySelector('[data-test="git-refs"]')?.textContent).toContain('SCORM 404');
    expect(section.querySelector('[data-test="commit-counts"]')?.textContent).toContain('коммитов: 10 · в основной ветке: 3');
    expect(section.querySelectorAll('a[href^="https://git/c/"]').length).toBe(8);
    [...section.querySelectorAll('button')].find((b) => b.textContent?.includes('все коммиты · 10'))!.click(); await nextTick();
    expect(section.querySelectorAll('a[href^="https://git/c/"]').length).toBe(10);
  });
});

describe('подзадачи со старыми назначениями (#22)', () => {
  const support = { id: 8, name: 'Поддержка', role: 'assignee', status: 'active', canBeAssignee: false };
  const submit = (input: HTMLInputElement) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  async function draft() {
    await mount();
    const input = host!.querySelector<HTMLInputElement>('input[placeholder="Новая задача…"]')!;
    input.value = 'Новая проверка';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input;
  }

  it('наследует первого доступного исполнителя и не создаёт дубликат по второму Enter', async () => {
    const people = [support, { id: 4, name: 'Архив', role: 'assignee', status: 'blocked' },
      { id: 5, name: 'Свидетель', role: 'auditor', status: 'active' },
      { id: 3, name: 'Агент', role: 'assignee', status: 'active', kind: 'agent' }];
    users.mockResolvedValueOnce(people);
    record.mockResolvedValue(task({ assignees: people }));
    createRecord.mockResolvedValueOnce({ id: 12 });
    const input = await draft();
    submit(input);
    submit(input);
    expect(createRecord).toHaveBeenCalledOnce();
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({ parentId: 61795, assigneeIds: [3] }));
    await flush();
    expect(host!.querySelector<HTMLInputElement>('input[placeholder="Новая задача…"]')?.value).toBe('');
  });

  it('без подходящего исполнителя действует правило разработки, при отказе сохраняет ввод для повтора', async () => {
    users.mockResolvedValueOnce([support]);
    record.mockResolvedValue(task({ assignees: [support] }));
    createRecord.mockRejectedValueOnce(new Error('Ошибка сохранения')).mockResolvedValueOnce({ id: 12 });
    const input = await draft();
    submit(input);
    await flush();
    expect(input.value).toBe('Новая проверка');
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [], data: { _dev: true } }));
    submit(input);
    await flush();
    expect(createRecord).toHaveBeenCalledTimes(2);
  });
});

describe('ответственный: первый исполнитель', () => {
  const people = [{ id: 9, name: 'Павел Морозов', role: 'assignee' }, { id: 3, name: 'Иван Соколов', role: 'assignee' }, { id: 7, name: 'claude-dev', role: 'assignee' }];
  const marked = () => [...host!.querySelectorAll('[data-responsible="true"]')].map((el) => el.textContent?.replace(/\s+/g, ' ').trim());

  it('метка «отвечает» стоит у первого в порядке сервера и только у него; остальные на месте', async () => {
    record.mockResolvedValue(task({ assignees: people }));
    await mount();
    expect(host!.querySelectorAll('[data-test="responsible-mark"]').length).toBe(1);
    expect(marked()[0]).toContain('Павел Морозов');
    expect(marked()[0]).toContain('отвечает');
    for (const p of people) expect(host!.textContent).toContain(p.name);
  });

  it('наблюдатель, назначенный раньше, отвечающим не считается', async () => {
    record.mockResolvedValue(task({ assignees: [{ id: 5, name: 'Наблюдатель', role: 'auditor' }, ...people] }));
    await mount();
    expect(marked()).toHaveLength(1);
    expect(marked()[0]).toContain('Павел Морозов');
  });

  it('без исполнителей метки нет', async () => {
    await mount();
    expect(host!.querySelector('[data-test="responsible-mark"]')).toBeNull();
    expect(host!.textContent).toContain('не назначены');
  });
});

describe('поля «Серьёзность», «Компонент», «Окружение» (#331)', () => {
  it('отображает и сохраняет серьёзность, компонент и окружение через updateRecord', async () => {
    record.mockResolvedValue(task({ data: { severity: 'P1', component: 'api', environment: 'staging' } }));
    updateRecord.mockResolvedValue({});
    await mount();

    expect(selectText('severity-select')).toContain('P1');
    await chooseOption('severity-select', 'P0 — Критичный');
    await flush();
    expect(updateRecord).toHaveBeenCalledWith(61795, {
      data: expect.objectContaining({ severity: 'P0', component: 'api', environment: 'staging' }),
    });

    const comp = q('[data-test="component-input"]') as HTMLInputElement;
    expect(comp.value).toBe('api');
    comp.value = 'Security';
    comp.dispatchEvent(new Event('blur'));
    await flush();
    expect(updateRecord).toHaveBeenCalledWith(61795, {
      data: expect.objectContaining({ component: 'security' }),
    });

    const env = q('[data-test="environment-input"]') as HTMLInputElement;
    expect(env.value).toBe('staging');
    env.value = 'saastest';
    env.dispatchEvent(new Event('blur'));
    await flush();
    expect(updateRecord).toHaveBeenCalledWith(61795, {
      data: expect.objectContaining({ environment: 'saastest' }),
    });
  });

  it('для наблюдателя (edit: false) показывает поля только для чтения', async () => {
    record.mockResolvedValue(task({
      data: { severity: 'P0', component: 'db', environment: 'prod' },
      rights: { edit: false, changeStatus: false, readOnlyReason: 'Вы наблюдатель' },
    }));
    await mount();

    expect(q('[data-test="severity-select"]')).toBeNull();
    expect(q('[data-test="component-input"]')).toBeNull();
    expect(q('[data-test="environment-input"]')).toBeNull();
    expect(q('[data-test="severity-readonly"]')?.textContent?.trim()).toBe('P0 — Критичный');
    expect(q('[data-test="component-readonly"]')?.textContent?.trim()).toBe('db');
    expect(q('[data-test="environment-readonly"]')?.textContent?.trim()).toBe('prod');
  });
});

describe('бейдж SLA по серьёзности в шапке панели (GitLab #333)', () => {
  it('показывает бейдж риска SLA для открытой P0 и итог для закрытой задачи', async () => {
    const soon = new Date(Date.now() + 3 * 3600_000).toISOString();
    record.mockResolvedValue(task({ data: { severity: 'P0', slaDeadlineAt: soon } }));
    await mount();
    expect(q('header [data-test="sla-risk-badge"]')?.textContent?.trim()).toBe('SLA риск');

    app!.unmount(); host!.remove();
    record.mockResolvedValue(task({ statusKey: 'done', data: { severity: 'P0', slaOutcome: 'breached' } }));
    await mount();
    expect(q('header [data-test="sla-risk-badge"]')?.textContent?.trim()).toBe('SLA: не успел');
  });
});

describe('10-cycle QA: исполнители без дубля, скриншоты комментариев без 401 и блок «Файлы»', () => {
  it('W1-03: один исполнитель не дублируется кнопкой-чипом в AssigneePicker', async () => {
    const dev = { id: 9, name: 'Павел Морозов', role: 'assignee', status: 'active' };
    users.mockResolvedValue([dev]);
    record.mockResolvedValue(task({ assignees: [dev] }));
    await mount();

    const trigger = q('[data-test="assignee-picker-trigger"]')!;
    expect(trigger.textContent?.trim()).toBe('+ исполнитель');
    expect(trigger.textContent).not.toContain('Павел Морозов');
    // В видимой строке исполнителей имя ровно один раз (выпадающий список в тесте замокан открытым как [data-test="menu"])
    const visibleChips = [...host!.querySelectorAll('[data-responsible="true"]')];
    expect(visibleChips).toHaveLength(1);
    expect(visibleChips[0]!.textContent).toContain('Павел Морозов');
  });

  it('W7-BUG-01: комментарий с <img src="/api/files/<sha256>"> в payload.html гидратируется через api.fileBlob в blob: и отзывается при размонтировании', async () => {
    const sha = 'c'.repeat(64);
    const created: string[] = [];
    const revoked: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => {
      const url = `blob:comment-${created.length + 1}`;
      created.push(url);
      return url;
    });
    URL.revokeObjectURL = vi.fn((u: string) => { revoked.push(u); });
    fileBlob.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    record.mockResolvedValue(task({
      actions: [{
        id: 77,
        type: 'comment',
        text: 'Смотри баг',
        authorName: 'Тестер',
        createdAt: '2026-12-13T10:00:00.000Z',
        payload: { html: `<p>Смотри баг</p><p><img src="/api/files/${sha}" alt="bug.png"></p>` },
      }],
    }));
    try {
      await mount();
      await flush();

      expect(fileBlob).toHaveBeenCalledWith(sha);
      const img = host!.querySelector<HTMLImageElement>('[data-block="feed"] img')!;
      expect(img).not.toBeNull();
      expect(img.getAttribute('src')).toBe('blob:comment-1');
      expect(img.getAttribute('alt')).toBe('bug.png');

      app!.unmount();
      app = undefined;
      expect(revoked).toContain('blob:comment-1');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('W7-BUG-06: блок «Файлы» показывает размер, миниатюру-превью и удаляет файл с подтверждением', async () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:thumb-1');
    URL.revokeObjectURL = vi.fn();
    downloadAttachment.mockResolvedValue(new Blob(['img'], { type: 'image/png' }));
    deleteRecordAttachment.mockResolvedValue({ ok: true });
    recordAttachments.mockResolvedValue([{
      id: 301,
      filename: 'screenshot.png',
      mimeType: 'image/png',
      size: 776,
      version: 1,
      hasContent: true,
      source: 'upload',
      uploadedBy: 1,
      createdAt: '2026-12-13T10:00:00.000Z',
    }]);
    try {
      await mount();
      await flush();

      const row = q('[data-test="task-file-301"]')!;
      expect(row).not.toBeNull();
      expect(row.querySelector('[data-test="task-file-size"]')?.textContent?.trim()).toBe('776 Б');
      expect(row.querySelector('[data-test="task-file-preview"]')).not.toBeNull();
      expect(row.querySelector('[data-test="task-file-delete"]')).not.toBeNull();

      row.querySelector<HTMLButtonElement>('[data-test="task-file-delete"]')!.click();
      await flush();
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(deleteRecordAttachment).toHaveBeenCalledWith(61795, 301, 1);
      expect(q('[data-test="task-file-301"]')).toBeNull();
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
