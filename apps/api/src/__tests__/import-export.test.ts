import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ObjectType } from '../metamodel.js';
import { validateFieldData } from '../field-validate.js';
import { assertTaskRules, validateCompositeData } from '../records/validation.js';
import { assertMeetingCrmDates } from '../crm/meetings.js';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  getObjectTypeByKey: vi.fn(),
  accountId: vi.fn(),
  accountTimezone: vi.fn(),
  userTimezone: vi.fn(),
  hiddenFieldKeys: vi.fn(),
  listRecords: vi.fn(),
  searchRecordsByFilter: vi.fn(),
  checkRecordCreate: vi.fn(),
  createRecord: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({
  getObjectTypeByKey: mocks.getObjectTypeByKey,
  accountId: mocks.accountId,
  accountTimezone: mocks.accountTimezone,
}));
vi.mock('../user-timezone.js', () => ({ userTimezone: mocks.userTimezone }));
vi.mock('../permissions.js', () => ({
  hiddenFieldKeys: mocks.hiddenFieldKeys,
  withoutHiddenFields: (ot: ObjectType, hidden: ReadonlySet<string>) => ({
    ...ot,
    fields: ot.fields.filter((f) => !hidden.has(f.key)),
  }),
}));
vi.mock('../records.js', () => ({
  listRecords: mocks.listRecords,
  searchRecordsByFilter: mocks.searchRecordsByFilter,
  checkRecordCreate: mocks.checkRecordCreate,
  createRecord: mocks.createRecord,
}));

import {
  MAX_IMPORT_ROWS,
  exportRecordsCsv,
  importRecordsCsv,
  parseCsv,
  resolveAssigneeIdsFromUsers,
} from '../import-export.js';

const makeField = (key: string, name: string, type: string, options: Record<string, unknown> = {}) => ({
  id: 1, key, name, type, options, set_name: '', position: 1,
});

const defaultStatuses = [
  { id: 1, key: 'new', name: 'Новая', color: '#888', active: true, is_initial: true, position: 1, time_limit_minutes: null, wip_limit: null },
  { id: 2, key: 'done', name: 'Готова', color: '#0a0', active: false, is_initial: false, position: 2, time_limit_minutes: null, wip_limit: null },
];

const accountUsers = [
  { id: 10, name: 'Иван', surname: 'Петров', login: 'ivan', email: 'ivan@example.com', status: 'active', canBeAssignee: true },
  { id: 11, name: 'Мария', surname: 'Сидорова', login: 'maria', email: 'maria@example.com', status: 'active', canBeAssignee: true },
  { id: 12, name: 'Алексей', surname: 'Смирнов', login: 'alex1', email: 'alex1@example.com', status: 'active', canBeAssignee: true },
  { id: 13, name: 'Алексей', surname: 'Кузнецов', login: 'alex2', email: 'alex2@example.com', status: 'active', canBeAssignee: true },
  { id: 14, name: 'Старый', surname: 'Сотрудник', login: 'old', email: 'old@example.com', status: 'blocked', canBeAssignee: true },
  { id: 15, name: 'Агент', surname: '', login: 'agent', email: 'agent@avateam.local', status: 'active', canBeAssignee: false },
  { id: 16, name: 'Уволенный', surname: 'Сотрудник', login: 'former', email: 'former@example.com', status: 'disabled', canBeAssignee: true },
];

let currentOt: ObjectType;
let nextId = 500;

beforeEach(() => {
  vi.resetAllMocks();
  nextId = 500;
  mocks.accountId.mockResolvedValue(1);
  mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
  mocks.userTimezone.mockResolvedValue('Asia/Yakutsk');
  mocks.hiddenFieldKeys.mockResolvedValue(new Set());
  mocks.query.mockResolvedValue({ rows: accountUsers });
  mocks.getObjectTypeByKey.mockImplementation(async () => currentOt);

  const validateInput = (input: Record<string, unknown>, actorId: number | null) => {
    const data = input.data as Record<string, unknown>;
    validateCompositeData(currentOt.fields, data);
    validateFieldData(currentOt.fields, data);
    if (currentOt.key === 'task') {
      assertTaskRules({
        typeKey: 'task',
        assigneeIds: input.assigneeIds as number[],
        dueAt: input.dueAt as string | undefined,
        actorId,
      });
    }
    if (currentOt.key === 'meeting') {
      assertMeetingCrmDates(input.startAt as string | undefined, input.dueAt as string | undefined);
    }
    const statusKey = input.statusKey as string | undefined;
    if (statusKey && !currentOt.statuses.some((s) => s.key === statusKey)) {
      throw Object.assign(new Error(`Неизвестный статус: ${statusKey}`), { status: 400 });
    }
  };

  mocks.checkRecordCreate.mockImplementation(async (input: Record<string, unknown>, actorId: number | null) => {
    validateInput(input, actorId);
  });
  mocks.createRecord.mockImplementation(async (input: Record<string, unknown>, actorId: number | null) => {
    validateInput(input, actorId);
    nextId += 1;
    return { id: nextId, ...input };
  });
});

describe('resolveAssigneeIdsFromUsers (#537)', () => {
  it('распознаёт имя/фамилию, обратный порядок, логин, id и (при allowEmailLookup) email', () => {
    expect(resolveAssigneeIdsFromUsers('Иван Петров', accountUsers)).toEqual([10]);
    expect(resolveAssigneeIdsFromUsers('Петров Иван', accountUsers)).toEqual([10]);
    expect(resolveAssigneeIdsFromUsers('maria', accountUsers)).toEqual([11]);
    expect(resolveAssigneeIdsFromUsers('ivan@example.com', accountUsers, { allowEmailLookup: true })).toEqual([10]);
    expect(resolveAssigneeIdsFromUsers('11', accountUsers)).toEqual([11]);
    expect(resolveAssigneeIdsFromUsers('Иван Петров, Мария Сидорова', accountUsers)).toEqual([10, 11]);
    expect(resolveAssigneeIdsFromUsers('Иван Петров, ivan', accountUsers)).toEqual([10]);
    expect(resolveAssigneeIdsFromUsers('', accountUsers)).toEqual([]);
  });

  it('отказывает для неизвестного, заблокированного, отключённого, служебного и неоднозначного сотрудника', () => {
    expect(() => resolveAssigneeIdsFromUsers('Никто', accountUsers)).toThrow('Сотрудник не найден: Никто');
    expect(() => resolveAssigneeIdsFromUsers('Старый Сотрудник', accountUsers)).toThrow('Сотрудник заблокирован — назначить нельзя');
    expect(() => resolveAssigneeIdsFromUsers('Уволенный Сотрудник', accountUsers)).toThrow('Сотрудник отключён — назначить нельзя');
    expect(() => resolveAssigneeIdsFromUsers('former', accountUsers)).toThrow('Сотрудник отключён — назначить нельзя');
    expect(() => resolveAssigneeIdsFromUsers('agent', accountUsers)).toThrow('Служебную учётную запись нельзя назначить исполнителем');
    expect(() => resolveAssigneeIdsFromUsers('Алексей', accountUsers)).toThrow('Найдено несколько сотрудников «Алексей» — укажите логин или ID');
    expect(() => resolveAssigneeIdsFromUsers('Алексей', accountUsers, { allowEmailLookup: true }))
      .toThrow('Найдено несколько сотрудников «Алексей» — укажите логин или email');
  });

  it('M3: запрещает поиск по email без allowEmailLookup и блокирует подбор сотрудников для клиента (isStaff=false)', () => {
    // По умолчанию (fail-closed) и для member поиск по email не срабатывает даже для active/blocked/disabled
    expect(() => resolveAssigneeIdsFromUsers('ivan@example.com', accountUsers)).toThrow('Сотрудник не найден: ivan@example.com');
    expect(() => resolveAssigneeIdsFromUsers('old@example.com', accountUsers, { allowEmailLookup: false }))
      .toThrow('Сотрудник не найден: old@example.com');
    expect(() => resolveAssigneeIdsFromUsers('former@example.com', accountUsers, { allowEmailLookup: false }))
      .toThrow('Сотрудник не найден: former@example.com');
    // Для внешнего клиента (isStaff=false) любая попытка указать исполнителя даёт единый отказ без перебора
    for (const token of ['Иван Петров', '10', 'ivan@example.com', 'old', 'former', 'Никто']) {
      expect(() => resolveAssigneeIdsFromUsers(token, accountUsers, { isStaff: false, allowEmailLookup: true }))
        .toThrow('Назначение исполнителей доступно только сотрудникам');
    }
    // Пустая ячейка исполнителей для клиента не вызывает ошибку
    expect(resolveAssigneeIdsFromUsers('', accountUsers, { isStaff: false })).toEqual([]);
  });
});

describe('importRecordsCsv / exportRecordsCsv round-trip (#533–#538)', () => {
  it('#533: экспорт и обратный импорт ссылок и составных/объектных полей проходят валидацию', async () => {
    currentOt = {
      id: 1, key: 'deal', name: 'Сделка', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [
        makeField('client', 'Контакт', 'contact'),
        makeField('manager', 'Сотрудник', 'employee'),
        makeField('dict_item', 'Категория', 'directory'),
        makeField('addr', 'Адрес', 'address'),
        makeField('per', 'Период', 'period'),
        makeField('price', 'Сумма с валютой', 'currency'),
      ],
    };
    mocks.listRecords.mockResolvedValue([
      {
        id: 1, title: 'QA-TEST Сделка', statusName: 'Новая', statusKey: 'new',
        assignees: [], createdAt: '2026-01-20T00:00:00.000Z', dueAt: null,
        data: {
          client: 123,
          manager: 10,
          dict_item: 77,
          addr: { street: 'Ленина 1', city: 'Якутск' },
          per: { from: '2026-01-01', to: '2026-01-31' },
          price: { amount: 5000, code: 'RUB' },
        },
      },
    ]);

    const exported = await exportRecordsCsv('deal', { userId: 10, role: 'admin', isStaff: true });
    const dry = await importRecordsCsv('deal', exported.csv, 10, true);
    expect(dry).toMatchObject({ total: 1, created: 1, failed: 0 });

    const real = await importRecordsCsv('deal', exported.csv, 10, false);
    expect(real).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'QA-TEST Сделка',
        data: {
          client: 123,
          manager: 10,
          dict_item: 77,
          addr: { street: 'Ленина 1', city: 'Якутск' },
          per: { from: '2026-01-01', to: '2026-01-31' },
          price: { amount: 5000, code: 'RUB' },
        },
      }),
      10,
    );
  });

  it('#534: экспорт нейтрализует формулы, а импорт снимает защитный апостроф у +7 и -', async () => {
    currentOt = {
      id: 2, key: 'contact', name: 'Контакт', base: 'contact', status_set_id: null, statuses: [],
      fields: [
        makeField('phone', 'Телефон', 'phone'),
        makeField('note', 'Заметка', 'text'),
        makeField('company', 'Организация', 'string'),
      ],
    };
    mocks.listRecords.mockResolvedValue([
      {
        id: 2, title: '- Срочный контакт', statusName: '', statusKey: '',
        assignees: [], createdAt: '2026-01-20T00:00:00.000Z', dueAt: null,
        data: {
          phone: '+7 914 000-00-00',
          note: '- пункт списка',
          company: "'ОАО Ромашка'",
        },
      },
    ]);

    const { csv } = await exportRecordsCsv('contact', { userId: 10, role: 'admin', isStaff: true });
    expect(csv).toContain("'+7 914 000-00-00");
    expect(csv).toContain("'- пункт списка");
    expect(csv).toContain("'- Срочный контакт");

    const res = await importRecordsCsv('contact', csv, 10, false);
    expect(res).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '- Срочный контакт',
        data: {
          phone: '+7 914 000-00-00',
          note: '- пункт списка',
          company: "'ОАО Ромашка'",
        },
      }),
      10,
    );
  });

  it('#535: чекбокс распознаёт ИСТИНА/ЛОЖЬ и отклоняет опечатки в dryRun и реальном импорте', async () => {
    currentOt = {
      id: 3, key: 'deal', name: 'Сделка', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [makeField('paid', 'Оплачено', 'checkbox')],
    };
    const csv = [
      'Название;Оплачено',
      'QA-TEST 1;ИСТИНА',
      'QA-TEST 2;ЛОЖЬ',
      'QA-TEST 3;даа',
    ].join('\n');

    const dry = await importRecordsCsv('deal', csv, 10, true);
    expect(dry).toMatchObject({ total: 3, created: 2, failed: 1 });
    expect(dry.results[2]).toMatchObject({ row: 4, ok: false, error: 'Поле «Оплачено» должно быть значением да/нет' });

    const real = await importRecordsCsv('deal', csv, 10, false);
    expect(real).toMatchObject({ total: 3, created: 2, failed: 1 });
    expect(mocks.createRecord.mock.calls[0]?.[0].data).toEqual({ paid: true });
    expect(mocks.createRecord.mock.calls[1]?.[0].data).toEqual({ paid: false });
  });

  it('#536: несуществующие даты и время вне 00:00–23:59 дают ошибку строки и не переносятся', async () => {
    currentOt = {
      id: 4, key: 'deal', name: 'Сделка', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [
        makeField('event_at', 'Дата и время', 'datetime'),
        makeField('day', 'Дата', 'date'),
      ],
    };
    const csv = [
      'Название;Дата и время;Дата',
      'QA-TEST 1;31.02.2026 10:00;',
      'QA-TEST 2;20.01.2026 25:99;',
      'QA-TEST 3;;31.02.2026',
      'QA-TEST 4;;2026-02-31',
      'QA-TEST 5;20.01.2026 24:00;',
      'QA-TEST 6;29.02.2024 10:00;29.02.2024',
    ].join('\n');

    const res = await importRecordsCsv('deal', csv, 10, false);
    expect(res).toMatchObject({ total: 6, created: 1, failed: 5 });
    expect(res.results.slice(0, 5).every((r) => !r.ok && /должно быть датой/.test(r.error ?? ''))).toBe(true);
    expect(res.results[5]?.ok).toBe(true);
    expect(mocks.createRecord).toHaveBeenCalledTimes(1);
    expect(mocks.createRecord.mock.calls[0]?.[0].data).toEqual({
      event_at: '2024-02-29T01:00:00.000Z',
      day: '2024-02-29',
    });
  });

  it('#537: импорт задач передаёт исполнителей и срок, а встреч — начало и окончание (включая round-trip)', async () => {
    // 1. Задачи: Название;Исполнители;Срок
    currentOt = {
      id: 5, key: 'task', name: 'Задача', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [],
    };
    const taskCsv = [
      'Название;Исполнители;Срок',
      'QA-TEST задача;Иван Петров;30.12.2026 10:00',
      'QA-TEST без исполнителя;;30.12.2026 10:00',
      'QA-TEST плохой срок;Иван Петров;31.02.2026 10:00',
    ].join('\n');

    const taskDry = await importRecordsCsv('task', taskCsv, 10, true);
    expect(taskDry).toMatchObject({ total: 3, created: 1, failed: 2 });
    expect(taskDry.columns).toMatchObject({ title: true, assignees: true, dueAt: true, ignored: [] });
    expect(taskDry.results[1]?.error).toBe('У задачи должен быть исполнитель');
    expect(taskDry.results[2]?.error).toContain('должно быть датой');

    const taskReal = await importRecordsCsv('task', taskCsv, 10, false);
    expect(taskReal).toMatchObject({ total: 3, created: 1, failed: 2 });
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        objectTypeKey: 'task',
        title: 'QA-TEST задача',
        assigneeIds: [10],
        dueAt: '2026-12-30T01:00:00.000Z',
      }),
      10,
    );

    // 2. Встречи: экспорт включает «Начало», обратный импорт создаёт встречу
    mocks.createRecord.mockClear();
    currentOt = {
      id: 6, key: 'meeting', name: 'Встреча', base: 'task', status_set_id: null, statuses: [],
      fields: [makeField('location', 'Место или ссылка', 'string')],
    };
    mocks.listRecords.mockResolvedValue([
      {
        id: 60, title: 'QA-TEST встреча', statusName: '', statusKey: '',
        assignees: [{ id: 10, name: 'Иван Петров', role: 'assignee' }],
        createdAt: '2026-12-20T00:00:00.000Z',
        startAt: '2026-12-30T01:00:00.000Z',
        dueAt: '2026-12-30T02:00:00.000Z',
        data: { location: 'Переговорная 1' },
      },
    ]);

    const meetingExport = await exportRecordsCsv('meeting', { userId: 10, role: 'admin', isStaff: true });
    const [meetingHeader] = parseCsv(meetingExport.csv);
    expect(meetingHeader).toContain('Начало');
    expect(meetingHeader).toContain('Срок');

    const meetingImport = await importRecordsCsv('meeting', meetingExport.csv, 10, false);
    expect(meetingImport).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(meetingImport.columns).toMatchObject({ title: true, assignees: true, startAt: true, dueAt: true });
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        objectTypeKey: 'meeting',
        title: 'QA-TEST встреча',
        assigneeIds: [10],
        startAt: '2026-12-30T01:00:00.000Z',
        dueAt: '2026-12-30T02:00:00.000Z',
        data: { location: 'Переговорная 1' },
      }),
      10,
    );
  });

  it('#538: пользовательское поле с названием «Срок» или «Статус» импортируется и переживает экспорт → импорт', async () => {
    currentOt = {
      id: 7, key: 'deal', name: 'Сделка', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [
        makeField('term', 'Срок', 'string'),
        makeField('custom_status', 'Статус', 'string'),
      ],
    };

    // Ручной CSV с заголовками «Срок» и «Статус» пишет в пользовательские поля
    const manualCsv = 'Название;Срок;Статус\nQA-TEST;до конца недели;Согласование';
    const manualRes = await importRecordsCsv('deal', manualCsv, 10, false);
    expect(manualRes).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(manualRes.columns.fields).toEqual(['term', 'custom_status']);
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'QA-TEST',
        data: { term: 'до конца недели', custom_status: 'Согласование' },
      }),
      10,
    );

    // Полный цикл экспорт → импорт сохраняет и системные, и пользовательские колонки
    mocks.createRecord.mockClear();
    mocks.listRecords.mockResolvedValue([
      {
        id: 70, title: 'QA-TEST roundtrip', statusName: 'Новая', statusKey: 'new',
        assignees: [], createdAt: '2026-12-20T00:00:00.000Z', dueAt: '2026-12-30T01:00:00.000Z',
        data: { term: 'до конца недели', custom_status: 'Согласование' },
      },
    ]);
    const exported = await exportRecordsCsv('deal', { userId: 10, role: 'admin', isStaff: true });
    const [hdr] = parseCsv(exported.csv);
    expect(hdr).toContain('Срок [term]');
    expect(hdr).toContain('Статус [custom_status]');

    const roundTrip = await importRecordsCsv('deal', exported.csv, 10, false);
    expect(roundTrip).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'QA-TEST roundtrip',
        statusKey: 'new',
        dueAt: '2026-12-30T01:00:00.000Z',
        data: { term: 'до конца недели', custom_status: 'Согласование' },
      }),
      10,
    );
  });

  it('M2: экспорт нейтрализует формулы с ведущими пробелами/переносами/NBSP, а импорт снимает защитный апостроф', async () => {
    currentOt = {
      id: 8, key: 'contact', name: 'Контакт', base: 'contact', status_set_id: null, statuses: [],
      fields: [
        makeField('note', 'Заметка', 'text'),
        makeField('extra', 'Дополнительно', 'string'),
      ],
    };
    mocks.listRecords.mockResolvedValue([
      {
        id: 80, title: ' =HYPERLINK("http://evil","x")', statusName: '', statusKey: '',
        assignees: [], createdAt: '2026-01-20T00:00:00.000Z', dueAt: null,
        data: {
          note: '\n=cmd|\' /C calc\'!A0',
          extra: '\u00a0+1+1',
        },
      },
    ]);

    const { csv } = await exportRecordsCsv('contact', { userId: 10, role: 'admin', isStaff: true });
    const [, exportedRow] = parseCsv(csv, ';');
    expect(exportedRow![1]).toBe('\' =HYPERLINK("http://evil","x")');
    expect(exportedRow![6]).toBe('\'\n=cmd|\' /C calc\'!A0');
    expect(exportedRow![7]).toBe('\'\u00a0+1+1');

    const res = await importRecordsCsv('contact', csv, 10, false, { role: 'admin', isStaff: true });
    expect(res).toMatchObject({ total: 1, created: 1, failed: 0 });
    expect(mocks.createRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '=HYPERLINK("http://evil","x")',
        data: {
          note: '=cmd|\' /C calc\'!A0',
          extra: '+1+1',
        },
      }),
      10,
    );
  });

  it('M3: отклоняет CSV с более чем MAX_IMPORT_ROWS (5000) строками данных HTTP 400 до валидации строк', async () => {
    currentOt = {
      id: 9, key: 'deal', name: 'Сделка', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [],
    };
    expect(MAX_IMPORT_ROWS).toBe(5_000);
    const lines = ['Название'];
    for (let i = 1; i <= MAX_IMPORT_ROWS + 1; i++) {
      lines.push(`Строка ${i}`);
    }
    const oversizedCsv = lines.join('\n');

    await expect(importRecordsCsv('deal', oversizedCsv, 10, true, { role: 'admin', isStaff: true }))
      .rejects.toMatchObject({ status: 400, message: `В файле слишком много строк: не больше ${MAX_IMPORT_ROWS}` });
    await expect(importRecordsCsv('deal', oversizedCsv, 10, false, { role: 'admin', isStaff: true }))
      .rejects.toMatchObject({ status: 400, message: `В файле слишком много строк: не больше ${MAX_IMPORT_ROWS}` });
    expect(mocks.checkRecordCreate).not.toHaveBeenCalled();
    expect(mocks.createRecord).not.toHaveBeenCalled();
  });

  it('M3: отклоняет disabled-пользователя и не позволяет member/client перебирать сотрудников по email', async () => {
    currentOt = {
      id: 10, key: 'task', name: 'Задача', base: 'task', status_set_id: 1, statuses: defaultStatuses,
      fields: [],
    };
    const csv = [
      'Название;Исполнители;Срок',
      'По email активного;ivan@example.com;30.12.2026 10:00',
      'По email отключённого;former@example.com;30.12.2026 10:00',
      'По логину отключённого;former;30.12.2026 10:00',
      'По логину активного;ivan;30.12.2026 10:00',
    ].join('\n');

    // member (staff): email не ищется (ни активный, ни отключённый), disabled по логину отклоняется, active по логину проходит
    const memberRes = await importRecordsCsv('task', csv, 10, true, { role: 'member', isStaff: true });
    expect(memberRes).toMatchObject({ total: 4, created: 1, failed: 3 });
    expect(memberRes.results[0]).toMatchObject({ ok: false, error: 'Сотрудник не найден: ivan@example.com' });
    expect(memberRes.results[1]).toMatchObject({ ok: false, error: 'Сотрудник не найден: former@example.com' });
    expect(memberRes.results[2]).toMatchObject({ ok: false, error: 'Сотрудник отключён — назначить нельзя: former' });
    expect(memberRes.results[3]).toMatchObject({ ok: true });
    // SQL-запрос для member не запрашивает колонку email
    expect(String(mocks.query.mock.calls[0]?.[0] ?? '')).toContain('NULL::text AS email');

    // admin (staff): email активного находит, email отключённого отклоняет как disabled
    mocks.query.mockClear();
    const adminRes = await importRecordsCsv('task', csv, 10, true, { role: 'admin', isStaff: true });
    expect(adminRes).toMatchObject({ total: 4, created: 2, failed: 2 });
    expect(adminRes.results[0]).toMatchObject({ ok: true });
    expect(adminRes.results[1]).toMatchObject({ ok: false, error: 'Сотрудник отключён — назначить нельзя: former@example.com' });
    expect(adminRes.results[2]).toMatchObject({ ok: false, error: 'Сотрудник отключён — назначить нельзя: former' });
    expect(adminRes.results[3]).toMatchObject({ ok: true });

    // client (isStaff=false): единый отказ без обращения к таблице users
    mocks.query.mockClear();
    const clientRes = await importRecordsCsv('task', csv, 99, true, { role: 'member', isStaff: false });
    expect(clientRes).toMatchObject({ total: 4, created: 0, failed: 4 });
    expect(clientRes.results.every((r) => !r.ok && r.error === 'Назначение исполнителей доступно только сотрудникам')).toBe(true);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
