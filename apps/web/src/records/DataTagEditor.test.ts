// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  forRecord: vi.fn(),
  list: vi.fn(),
  addEntry: vi.fn(),
  updateEntry: vi.fn(),
  deleteEntry: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    dataTags: {
      forRecord: mocks.forRecord,
      list: mocks.list,
      addEntry: mocks.addEntry,
      updateEntry: mocks.updateEntry,
      deleteEntry: mocks.deleteEntry,
    },
  },
}));

vi.mock('@/lib/action-help', () => ({ confirmAction: async () => true }));

import DataTagEditor from './DataTagEditor.vue';

const TAGS = [
  {
    id: 1,
    key: 'expense',
    name: 'Расход',
    color: '#ef4444',
    icon: null,
    appliesTo: ['task'],
    fields: [{ key: 'sum', label: 'Сумма', type: 'number', required: true }],
    summaryConfig: {},
    isActive: true,
  },
];

const ENTRIES = [
  {
    id: 10,
    dataTagId: 1,
    recordId: 77,
    actionId: 100,
    values: { sum: 500 },
    createdBy: 1,
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-30T00:00:00.000Z',
  },
];

let app: App | null = null;
let host: HTMLDivElement;

async function mountEditor(props: { recordId: number; objectTypeKey: string; mayEdit?: boolean }) {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(DataTagEditor, props) });
  app.mount(host);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = null;
  vi.resetAllMocks();
});

describe('DataTagEditor (#504): скрывает кнопки мутации при read-only доступе', () => {
  it('скрывает «Добавить», редактирование и удаление строк, когда сервер вернул canEdit: false', async () => {
    mocks.forRecord.mockResolvedValue({ entries: ENTRIES, summaries: {}, canEdit: false });
    mocks.list.mockResolvedValue(TAGS);

    await mountEditor({ recordId: 77, objectTypeKey: 'task' });

    expect(host.textContent).toContain('Расход');
    expect(host.textContent).toContain('500');
    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.find((b) => b.textContent?.includes('Добавить'))).toBeUndefined();
    expect(host.querySelector('button[aria-label="Редактировать строку"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Удалить строку"]')).toBeNull();
  });

  it('скрывает кнопки мутации при пропе mayEdit: false даже если сервер не прислал canEdit', async () => {
    mocks.forRecord.mockResolvedValue({ entries: [], summaries: {} });
    mocks.list.mockResolvedValue(TAGS);

    await mountEditor({ recordId: 77, objectTypeKey: 'task', mayEdit: false });

    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.find((b) => b.textContent?.includes('Добавить'))).toBeUndefined();
    expect(host.textContent).toContain('Только просмотр.');
  });

  it('показывает кнопки добавления, правки и удаления при canEdit: true', async () => {
    mocks.forRecord.mockResolvedValue({ entries: ENTRIES, summaries: {}, canEdit: true });
    mocks.list.mockResolvedValue(TAGS);

    await mountEditor({ recordId: 77, objectTypeKey: 'task' });

    const buttons = Array.from(host.querySelectorAll('button'));
    expect(buttons.find((b) => b.textContent?.includes('Добавить'))).toBeDefined();
    expect(host.querySelector('button[aria-label="Редактировать строку"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Удалить строку"]')).not.toBeNull();
  });
});

describe('DataTagEditor (#741): подполе datetime рендерит datetime-local и не теряет время при правке', () => {
  const DATETIME_TAGS = [
    {
      id: 2,
      key: 'qa_test',
      name: 'QA-TEST',
      color: '#3b82f6',
      icon: null,
      appliesTo: ['task'],
      fields: [
        { key: 'day', label: 'Дата', type: 'date' },
        { key: 'when', label: 'Дата и время', type: 'datetime', required: true },
        { key: 'note', label: 'Заметка', type: 'string' },
      ],
      summaryConfig: {},
      isActive: true,
    },
  ];

  const DATETIME_ENTRIES = [
    {
      id: 20,
      dataTagId: 2,
      recordId: 77,
      actionId: 200,
      values: { day: '2026-12-27', when: '2026-12-27T14:30:00+09:00', note: 'исходная' },
      createdBy: 1,
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z',
    },
  ];

  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  };

  it('при добавлении рендерит <input type="datetime-local"> для datetime и <input type="date"> для date', async () => {
    mocks.forRecord.mockResolvedValue({ entries: [], summaries: {}, canEdit: true });
    mocks.list.mockResolvedValue(DATETIME_TAGS);
    mocks.addEntry.mockResolvedValue(DATETIME_ENTRIES[0]);

    await mountEditor({ recordId: 77, objectTypeKey: 'task' });

    const addBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Добавить'))!;
    addBtn.click();
    await flush();

    const dateInput = document.body.querySelector<HTMLInputElement>('input[type="date"]');
    const dateTimeInput = document.body.querySelector<HTMLInputElement>('input[type="datetime-local"]');
    expect(dateInput).not.toBeNull();
    expect(dateTimeInput).not.toBeNull();

    dateInput!.value = '2026-12-27';
    dateInput!.dispatchEvent(new Event('change', { bubbles: true }));
    dateTimeInput!.value = '2026-12-27T14:30';
    dateTimeInput!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    const saveBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('Сохранить'))!;
    saveBtn.click();
    await flush();

    expect(mocks.addEntry).toHaveBeenCalledTimes(1);
    const [, , payload] = mocks.addEntry.mock.calls[0]!;
    expect(payload.day).toBe('2026-12-27');
    expect(payload.when).toBe(new Date(2026, 11, 27, 14, 30, 0).toISOString());
  });

  it('при редактировании показывает сохранённое время и сохраняет его при смене даты', async () => {
    mocks.forRecord.mockResolvedValue({ entries: DATETIME_ENTRIES, summaries: {}, canEdit: true });
    mocks.list.mockResolvedValue(DATETIME_TAGS);
    mocks.updateEntry.mockResolvedValue(DATETIME_ENTRIES[0]);

    await mountEditor({ recordId: 77, objectTypeKey: 'task' });

    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Редактировать строку"]')!;
    editBtn.click();
    await flush();

    const dateTimeInput = document.body.querySelector<HTMLInputElement>('input[type="datetime-local"]');
    expect(dateTimeInput).not.toBeNull();

    // Значение из API (2026-12-27T14:30:00+09:00) отображается в локальном datetime-local формате с часами и минутами.
    const orig = new Date('2026-12-27T14:30:00+09:00');
    const pad = (n: number) => String(n).padStart(2, '0');
    const expectedOrigLocal = `${orig.getFullYear()}-${pad(orig.getMonth() + 1)}-${pad(orig.getDate())}T${pad(orig.getHours())}:${pad(orig.getMinutes())}`;
    expect(dateTimeInput!.value).toBe(expectedOrigLocal);

    // Меняем только дату на 2026-12-28, оставляя время прежним.
    const nextLocal = `2026-12-28T${pad(orig.getHours())}:${pad(orig.getMinutes())}`;
    dateTimeInput!.value = nextLocal;
    dateTimeInput!.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();

    const saveBtn = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.includes('Сохранить'))!;
    saveBtn.click();
    await flush();

    expect(mocks.updateEntry).toHaveBeenCalledTimes(1);
    const [, entryId, payload] = mocks.updateEntry.mock.calls[0]!;
    expect(entryId).toBe(20);
    expect(payload.when).toBe(new Date(2026, 11, 28, orig.getHours(), orig.getMinutes(), 0).toISOString());
    // Время не потеряно: локальные часы и минуты совпадают с исходным значением.
    const saved = new Date(payload.when as string);
    expect(saved.getHours()).toBe(orig.getHours());
    expect(saved.getMinutes()).toBe(orig.getMinutes());
  });
});
