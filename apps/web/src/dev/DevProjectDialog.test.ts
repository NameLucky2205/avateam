// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, type App } from 'vue';
import DevProjectDialog from './DevProjectDialog.vue';
import { chooseOption } from './dev-select.test-helper';
import { currentUser } from '../auth';
import type { Person } from '../lib/people';

const { createRecord, updateRecord, record, users, createBoard, saveProjectCode, addAssignee, success, searchRecords } = vi.hoisted(() => ({
  addAssignee: vi.fn(),
  createRecord: vi.fn(), updateRecord: vi.fn(), record: vi.fn(), users: vi.fn(), createBoard: vi.fn(), saveProjectCode: vi.fn(),
  success: vi.fn(), searchRecords: vi.fn(),
}));
vi.mock('../api', () => ({ api: { createRecord, updateRecord, record, users, addAssignee, searchRecords, boards: { create: createBoard, saveProjectCode } } }));
vi.mock('../auth', async () => ({ currentUser: (await import('vue')).ref(null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success } }));
vi.mock('./AssigneePicker.vue', () => ({ default: defineComponent({
  props: ['people', 'selected'], emits: ['toggle'],
  setup: (props, { emit }) => () => h('div', { 'data-picker': '' }, (props.people as Person[]).map((person) =>
    h('button', { type: 'button', 'data-person': person.id, onClick: () => emit('toggle', person.id) }, person.name)
  )),
}) }));

const staff = (id: number, overrides: Partial<Person> = {}): Person => ({
  id, name: `Сотрудник ${id}`, login: `staff${id}`, role: 'member', kind: 'staff', status: 'active', type: 'user', ...overrides,
});
let app: App;
let host: HTMLDivElement;
let state: { open: boolean; projectId: number | null; existingProjectNames: string[] };
let created: ReturnType<typeof vi.fn<() => void>>;
let saved: ReturnType<typeof vi.fn<() => void>>;
const flush = async () => { await nextTick(); await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!;
/** Список «кому открыт проект»: в окне создания выше него стоит ещё список участников. */
const access = () => [...dialog().querySelectorAll<HTMLElement>('[data-picker]')].at(-1)!;
const membersBox = () => dialog().querySelector<HTMLElement>('[data-test=project-create-members]')!;
const button = (text: string) => [...dialog().querySelectorAll<HTMLButtonElement>('button')].find((element) => element.textContent?.trim() === text)!;

function mount(projectId: number | null = null, names: string[] = [], extra: Record<string, unknown> = {}): void {
  state = reactive({ open: true, projectId, existingProjectNames: names, ...extra });
  created = vi.fn<() => void>(); saved = vi.fn<() => void>();
  app = createApp(defineComponent({ setup: () => () => h(DevProjectDialog, {
    ...state,
    'onUpdate:open': (value: boolean) => { state.open = value; },
    onCreated: created,
    onSaved: saved,
  }) }));
  host = document.createElement('div'); document.body.append(host); app.mount(host);
}
async function name(value = 'Новый проект'): Promise<void> {
  const input = dialog().querySelector<HTMLInputElement>('#dev-project-name')!;
  input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
}
async function choose(mode: string): Promise<void> {
  dialog().querySelector<HTMLInputElement>(`input[type=radio][value=${mode}]`)!.click(); await nextTick();
}
function metadata(overrides: Record<string, unknown> = {}) {
  return { id: 17, title: 'Существующий проект', projectVisibility: { mode: 'selected', userIds: [1, 2], ownerId: 1, canManage: true, ...overrides } };
}

beforeEach(() => {
  vi.resetAllMocks();
  currentUser.value = { id: 1, login: 'author', name: 'Автор', role: 'member' };
  createRecord.mockResolvedValue({ id: 17, title: 'Новый проект' });
  updateRecord.mockResolvedValue({ id: 17 });
  record.mockResolvedValue(metadata());
  users.mockResolvedValue([staff(1), staff(2), staff(3), staff(4, { status: 'blocked' }), staff(5, { kind: 'agent' }), staff(6, { kind: 'client' }), staff(7, { type: 'group' })]);
  createBoard.mockResolvedValue({ id: 18 });
});
afterEach(() => {
  app?.unmount(); host?.remove(); currentUser.value = null;
});

describe('видимость проекта при создании', () => {
  it('новый проект по умолчанию личный и создаётся сразу с правами', async () => {
    mount(); await flush(); await name();
    expect(dialog().querySelector<HTMLInputElement>('input[value=private]')!.checked).toBe(true);
    button('Создать проект').click(); await flush();
    expect(createRecord).toHaveBeenCalledWith({ objectTypeKey: 'project', title: 'Новый проект', projectVisibility: { mode: 'private', userIds: [] } });
    expect(createBoard).toHaveBeenCalledWith({ name: 'Задачи', kind: 'standard', projectId: 17 });
    expect(created).toHaveBeenCalledWith({ projectId: 17, title: 'Новый проект', board: { id: 18 } });
    expect(state.open).toBe(false);
  });
  it('режим всем передаётся одним запросом создания', async () => {
    mount(); await flush(); await name(); await choose('all');
    button('Создать проект').click(); await flush();
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({ projectVisibility: { mode: 'all', userIds: [] } }));
    expect(updateRecord).not.toHaveBeenCalled();
  });
  it('выбранные сотрудники получают доступ, автор не выбирается повторно', async () => {
    mount(); await flush(); await name(); await choose('selected');
    expect(button('Создать проект').disabled).toBe(true);
    expect([...access().querySelectorAll('[data-person]')].map((element) => element.getAttribute('data-person'))).toEqual(['2', '3']);
    access().querySelector<HTMLButtonElement>('[data-person="2"]')!.click(); await nextTick();
    await choose('private'); await choose('selected');
    expect(dialog().textContent).toContain('Сотрудник 2 ×');
    button('Создать проект').click(); await flush();
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({ projectVisibility: { mode: 'selected', userIds: [2] } }));
  });
  it('нельзя создать проект без названия или с повторным названием', async () => {
    mount(null, ['Новый проект']); await flush();
    expect(button('Создать проект').disabled).toBe(true);
    await name(' новый проект ');
    expect(button('Создать проект').disabled).toBe(true);
    expect(dialog().textContent).toContain('Проект с таким названием уже есть');
    expect(createRecord).not.toHaveBeenCalled();
  });
  it('ошибка создания сохраняет введённые название и видимость для повторения', async () => {
    createRecord.mockRejectedValueOnce(new Error('Нет связи'));
    mount(); await flush(); await name(); await choose('all');
    button('Создать проект').click(); await flush();
    expect(dialog().querySelector('[role=alert]')!.textContent).toBe('Нет связи');
    expect(dialog().querySelector<HTMLInputElement>('#dev-project-name')!.value).toBe('Новый проект');
    expect(dialog().querySelector<HTMLInputElement>('input[value=all]')!.checked).toBe(true);
    expect(createBoard).not.toHaveBeenCalled();
    button('Создать проект').click(); await flush();
    expect(created).toHaveBeenCalledTimes(1);
  });
  it('при ошибке первой доски повторяет только доску, даже после закрытия диалога', async () => {
    createBoard.mockRejectedValueOnce(new Error('Нет связи'));
    mount(); await flush(); await name();
    button('Создать проект').click(); await flush();
    expect(dialog().textContent).toContain('Проект уже создан');
    expect(dialog().querySelector<HTMLInputElement>('#dev-project-name')!.disabled).toBe(true);
    button('Отмена').click(); await flush();
    state.open = true; await flush();
    button('Создать доску').click(); await flush();
    expect(createRecord).toHaveBeenCalledTimes(1);
    expect(createBoard).toHaveBeenCalledTimes(2);
    expect(created).toHaveBeenCalledTimes(1);
  });
  it('не создаёт дубли при повторном нажатии во время сохранения', async () => {
    let resolve!: (project: { id: number; title: string }) => void;
    createRecord.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    mount(); await flush(); await name();
    dialog().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    dialog().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(createRecord).toHaveBeenCalledTimes(1);
    resolve({ id: 17, title: 'Новый проект' }); await flush();
    expect(createBoard).toHaveBeenCalledTimes(1);
  });
  it('сбой списка сотрудников блокирует выбранных людей, но личный проект можно создать', async () => {
    users.mockRejectedValueOnce(new Error('Нет связи'));
    mount(); await flush(); await name(); await choose('selected');
    expect(dialog().textContent).toContain('Не удалось загрузить сотрудников: Нет связи');
    expect(button('Создать проект').disabled).toBe(true);
    button('Повторить загрузку').click(); await flush();
    expect(dialog().querySelector('[data-person="2"]')).not.toBeNull();
    await choose('private'); button('Создать проект').click(); await flush();
    expect(created).toHaveBeenCalledTimes(1);
  });
});

describe('изменение видимости существующего проекта', () => {
  it('загружает выбранных людей и сохраняет видимость без изменения названия', async () => {
    mount(17); await flush();
    expect(record).toHaveBeenCalledWith(17);
    expect(dialog().querySelector<HTMLInputElement>('input[value=selected]')!.checked).toBe(true);
    expect(dialog().textContent).toContain('Сотрудник 2 ×');
    await choose('private'); button('Сохранить').click(); await flush();
    expect(updateRecord).toHaveBeenCalledWith(17, { projectVisibility: { mode: 'private', userIds: [] } });
    expect(createRecord).not.toHaveBeenCalled();
    expect(createBoard).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledWith(17);
  });
  it('без canManage не показывает настройки и не разрешает сохранение', async () => {
    record.mockResolvedValueOnce(metadata({ canManage: false }));
    mount(17); await flush();
    expect(dialog().textContent).toContain('У вас нет права менять видимость этого проекта');
    expect(dialog().querySelector('fieldset')).toBeNull();
    expect(button('Сохранить').disabled).toBe(true);
    dialog().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(updateRecord).not.toHaveBeenCalled();
  });
  it('отсутствующая информация о правах не заменяется догадкой по автору', async () => {
    record.mockResolvedValueOnce({ id: 17, title: 'Проект', authorId: 1 });
    mount(17); await flush();
    expect(button('Сохранить').disabled).toBe(true);
    expect(dialog().querySelector('fieldset')).toBeNull();
  });
  it('ошибку чтения можно повторить, до получения настроек сохранять нельзя', async () => {
    record.mockRejectedValueOnce(new Error('Нет связи'));
    mount(17); await flush();
    expect(button('Сохранить').disabled).toBe(true);
    expect(dialog().textContent).toContain('Нет связи');
    button('Повторить загрузку настроек').click(); await flush();
    expect(button('Сохранить').disabled).toBe(false);
    expect(record).toHaveBeenCalledTimes(2);
  });
  it('недоступного сотрудника нужно явно убрать перед сохранением выбранного доступа', async () => {
    record.mockResolvedValueOnce(metadata({ userIds: [1, 2, 4] }));
    mount(17); await flush();
    expect(button('Сохранить').disabled).toBe(true);
    dialog().querySelector<HTMLButtonElement>('[aria-label="Убрать доступ: Сотрудник 4"]')!.click(); await nextTick();
    button('Сохранить').click(); await flush();
    expect(updateRecord).toHaveBeenCalledWith(17, { projectVisibility: { mode: 'selected', userIds: [2] } });
  });
});

describe('тип, вложенность и ключ при создании проекта (GitLab #372)', () => {
  const pick = async (id: string, value: string) => {
    const el = dialog().querySelector<HTMLInputElement | HTMLButtonElement>(`[data-test=${id}]`)!;
    if (el.tagName === 'BUTTON') {
      await chooseOption(el as HTMLButtonElement, value);
      return;
    }
    (el as HTMLInputElement).value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
  };
  const projects = [{ projectId: 5, name: 'Платформа' }, { projectId: 6, name: 'КластерЗадач' }];

  it('ничего не выбрано — настройки проекта не сохраняются, создание как раньше', async () => {
    saveProjectCode.mockClear();
    mount(null, [], { projects }); await flush(); await name();
    button('Создать проект').click(); await flush();
    expect(saveProjectCode).not.toHaveBeenCalled();
    expect(createBoard).toHaveBeenCalledTimes(1);
    expect(state.open).toBe(false);
  });

  it('описание, заказчик и участники задаются сразу при создании', async () => {
    saveProjectCode.mockClear(); addAssignee.mockReset(); addAssignee.mockResolvedValue([]);
    mount(); await flush(); await name('Пилот у заказчика');
    expect(dialog().querySelector('[data-test=project-create-badge]')!.textContent).not.toBe('?');
    const fill = async (id: string, value: string) => {
      const el = dialog().querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-test=${id}]`)!;
      el.value = value; el.dispatchEvent(new Event('input')); await nextTick();
    };
    await fill('project-create-summary', ' Пилотное внедрение ');
    await fill('project-create-customer', 'Вектор');
    membersBox().querySelector<HTMLButtonElement>('[data-person="2"]')!.click(); await nextTick();
    membersBox().querySelector<HTMLButtonElement>('[data-person="3"]')!.click(); await nextTick();
    // Проект «только мне»: участники его не увидят — окно об этом говорит заранее.
    expect(dialog().querySelector('[data-test=project-create-members-warning]')).not.toBeNull();
    await choose('all');
    expect(dialog().querySelector('[data-test=project-create-members-warning]')).toBeNull();
    button('Создать проект').click(); await flush();
    expect(saveProjectCode).toHaveBeenCalledWith(17, expect.objectContaining({ summary: 'Пилотное внедрение', customer: 'Вектор' }));
    expect(addAssignee.mock.calls).toEqual([[17, 2, 'participant'], [17, 3, 'participant']]);
    expect(state.open).toBe(false);
  });

  it('обрыв на участниках: повтор добавляет только оставшихся и не создаёт проект заново', async () => {
    createRecord.mockClear(); addAssignee.mockReset();
    addAssignee.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('сеть')).mockResolvedValue([]);
    mount(); await flush(); await name('Проект с командой'); await choose('all');
    membersBox().querySelector<HTMLButtonElement>('[data-person="2"]')!.click(); await nextTick();
    membersBox().querySelector<HTMLButtonElement>('[data-person="3"]')!.click(); await nextTick();
    button('Создать проект').click(); await flush();
    expect(dialog().textContent).toContain('Не удалось добавить участников');
    expect(state.open).toBe(true);
    [...dialog().querySelectorAll<HTMLButtonElement>('button[type=submit]')].at(-1)!.click(); await flush();
    expect(createRecord).toHaveBeenCalledTimes(1);
    expect(addAssignee.mock.calls.map((c) => c[1])).toEqual([2, 3, 3]);
    expect(state.open).toBe(false);
  });

  it('длинное название проекта в списке «Входит в» не распирает окно: кнопки остаются на виду', async () => {
    // Вёрстку happy-dom не считает, поэтому держим сами условия: fieldset и поле списка обязаны уметь сжиматься.
    const src = (await import('./DevProjectDialog.vue?raw')).default as string;
    expect(src).toMatch(/data-test="project-create-settings" class="min-w-0 /);
    expect(src).toContain('grid-cols-[6.5rem_minmax(0,1fr)]');
    for (const id of ['project-create-kind', 'project-create-parent']) {
      const idx = src.indexOf(`data-test="${id}"`);
      const tag = src.slice(src.lastIndexOf('<DevSelect', idx), src.indexOf('/>', idx));
      expect(tag, id).toContain('w-full min-w-0');
    }
  });

  it('ключ подбирается из названия мимо занятых и берётся кнопкой; тип и родитель уходят одним запросом', async () => {
    saveProjectCode.mockClear(); saveProjectCode.mockResolvedValue({});
    mount(null, [], { projects, takenTaskKeys: ['PP'] }); await flush(); await name('Пилот Плюс');
    const key = dialog().querySelector<HTMLInputElement>('[data-test=project-create-key]')!;
    expect(key.placeholder).toBe('PP2');
    expect(dialog().querySelector('[data-test=project-create-key-hint]')!.textContent).toContain('AVA-60408');
    dialog().querySelector<HTMLButtonElement>('[data-test=project-create-key-suggest]')!.click(); await nextTick();
    expect(key.value).toBe('PP2');
    expect(dialog().querySelector('[data-test=project-create-key-hint]')!.textContent).toContain('PP2-60408');
    await pick('project-create-kind', 'Внешний — делаем для заказчика: пилот нашего продукта или чужой продукт на заказ');
    await pick('project-create-parent', 'Платформа');
    button('Создать проект').click(); await flush();
    expect(saveProjectCode).toHaveBeenCalledWith(17, {
      kind: 'external', isProduct: false, taskKey: 'PP2', parentId: 5, codeMode: null, externalUrl: '', repoIds: [],
    });
    expect(createBoard).toHaveBeenCalledWith({ name: 'Задачи', kind: 'standard', projectId: 17 });
    expect(state.open).toBe(false);
  });

  it('негодный ключ не даёт создать проект; без проектов выбора родителя нет', async () => {
    mount(); await flush(); await name();
    expect(dialog().querySelector('[data-test=project-create-parent]')).toBeNull();
    await pick('project-create-key', 'ava');
    expect(button('Создать проект').disabled).toBe(true);
    expect(dialog().textContent).toContain('занят системой');
    await pick('project-create-key', 'np');
    expect(button('Создать проект').disabled).toBe(false);
  });

  it('ключ занят на сервере: проект не дублируется, ключ можно исправить и повторить', async () => {
    const before = createRecord.mock.calls.length;
    saveProjectCode.mockClear(); createBoard.mockClear();
    saveProjectCode.mockRejectedValueOnce(new Error('Ключ NP уже выдан проекту «Другой»')).mockResolvedValue({});
    mount(); await flush(); await name();
    await pick('project-create-key', 'np');
    button('Создать проект').click(); await flush();
    expect(dialog().textContent).toContain('Не удалось сохранить тип, ключ и вложенность');
    expect(dialog().textContent).toContain('уже выдан');
    expect(createBoard).not.toHaveBeenCalled();
    const key = dialog().querySelector<HTMLInputElement>('[data-test=project-create-key]')!;
    expect(key.closest('fieldset')!.disabled).toBe(false);
    await pick('project-create-key', 'np2');
    button('Сохранить и создать доску').click(); await flush();
    expect(createRecord.mock.calls.length - before).toBe(1);
    expect(saveProjectCode).toHaveBeenLastCalledWith(17, expect.objectContaining({ taskKey: 'NP2' }));
    expect(createBoard).toHaveBeenCalledTimes(1);
    expect(state.open).toBe(false);
  });

  it('выбор заказчика из справочника передаёт counterpartyId при создании проекта', async () => {
    searchRecords.mockResolvedValue({ data: [{ id: 42, title: 'ООО Ромашка' }] });
    mount(); await flush(); await name('Внешний пилот');
    const pickerInput = dialog().querySelector<HTMLInputElement>('[data-test=project-create-customer-picker] input')!;
    pickerInput.value = 'Ром'; pickerInput.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 320));
    await flush();
    const option = [...dialog().querySelectorAll<HTMLButtonElement>('[data-test=project-create-customer-picker] button')]
      .find((b) => b.textContent?.trim() === 'ООО Ромашка')!;
    option.click(); await nextTick();
    expect(dialog().querySelector('[data-test=project-create-customer]')).toBeNull();
    button('Создать проект').click(); await flush();
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({ counterpartyId: 42 }));
    expect(saveProjectCode).not.toHaveBeenCalled();
  });
});
