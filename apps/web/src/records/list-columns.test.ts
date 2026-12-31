import { describe, it, expect, beforeEach } from 'vitest';
import {
  defaultFieldColumns,
  allColumns, loadColumnPrefs, saveColumnPrefs, serverSortField, sortRows, sortValue, DEFAULT_VISIBLE,
  TICKET_DEFAULT_VISIBLE, type ListColumn,
} from './list-columns';
import type { FieldRow, RecordFull } from '../api';

/**
 * Колонки списка: состав, сортировка и сохранение выбора. Настройка приходит из
 * localStorage, то есть из недоверенного источника — мусор в нём не должен
 * ломать список, а неизвестные колонки не должны в него просачиваться.
 */
function row(patch: Partial<RecordFull> = {}): RecordFull {
  return {
    id: 1, title: 'Договор', statusKey: null, statusName: null, statusColor: null, statusId: null,
    teamId: null, teamName: null, data: {}, assignees: [],
    startAt: null, dueAt: null, createdAt: '2026-01-01T00:00:00.000Z',
    objectTypeId: 1, objectTypeKey: 'contract', objectTypeName: 'Договор',
    projectId: null, counterpartyId: null, parentId: null,
    counterpartyName: null, projectName: null, parentTitle: null,
    authorId: null, updatedAt: null,
    ...patch,
  } as RecordFull;
}

const FIELDS: FieldRow[] = [
  { id: 1, key: 'amount', name: 'Сумма договора', type: 'money', options: {} },
  { id: 2, key: 'number', name: '№ договора', type: 'string', options: {} },
];

const COLS = allColumns(FIELDS);
const col = (key: string): ListColumn => COLS.find((c) => c.key === key)!;

// Тесты идут без браузера, поэтому хранилище подменяем простым объектом в памяти:
// проверяем нашу логику чтения и валидации, а не реализацию браузера.
function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => { map.delete(k); },
    setItem: (k: string, v: string) => { map.set(k, v); },
  } as Storage;
}

beforeEach(() => {
  globalThis.localStorage = memoryStorage();
});

describe('колонки: состав', () => {
  it('собирает системные колонки и поля типа объекта', () => {
    expect(COLS.some((c) => c.key === 'title' && c.kind === 'system')).toBe(true);
    expect(COLS.some((c) => c.key === 'f:amount' && c.fieldKey === 'amount')).toBe(true);
  });

  it('денежное поле выравнивается вправо', () => {
    expect(col('f:amount').align).toBe('right');
    expect(col('f:number').align).toBe('left');
  });

  it('в наборе по умолчанию только осмысленный минимум', () => {
    expect(DEFAULT_VISIBLE).toContain('title');
    // название показывает предмет продажи, поэтому контрагент нужен рядом
    expect(DEFAULT_VISIBLE).toContain('counterparty');
    expect(DEFAULT_VISIBLE).not.toContain('created');
  });
});

describe('колонки: сохранение выбора', () => {
  it('возвращает сохранённые видимость, ширины и сортировку', () => {
    saveColumnPrefs('contract', {
      visible: ['id', 'title', 'f:amount'],
      widths: { title: 400 },
      sort: { key: 'f:amount', dir: 'desc' },
    });
    const p = loadColumnPrefs('contract', COLS);
    expect(p.visible).toEqual(['id', 'title', 'f:amount']);
    expect(p.widths.title).toBe(400);
    expect(p.sort).toEqual({ key: 'f:amount', dir: 'desc' });
  });

  it('настройки разных типов объектов не смешиваются', () => {
    saveColumnPrefs('contract', { visible: ['id', 'f:amount'], widths: {}, sort: null });
    expect(loadColumnPrefs('task', COLS).visible).toBeNull();
  });

  it('неизвестные колонки из хранилища отбрасываются', () => {
    saveColumnPrefs('contract', { visible: ['title', 'f:удалённое_поле'], widths: { 'f:нет': 200 }, sort: null });
    const p = loadColumnPrefs('contract', COLS);
    expect(p.visible).toEqual(['title']);
    expect(p.widths).toEqual({});
  });

  it('мусор в хранилище не роняет список', () => {
    localStorage.setItem('avateam:records:contract:columns', '{не json');
    const p = loadColumnPrefs('contract', COLS);
    expect(p.visible).toBeNull();
    expect(p.sort).toBeNull();
  });

  it('нелепые ширины отбрасываются', () => {
    saveColumnPrefs('contract', { visible: null, widths: { title: 5, id: 5000, project: 200 }, sort: null });
    const p = loadColumnPrefs('contract', COLS);
    expect(p.widths).toEqual({ project: 200 });
  });
});

describe('колонки: сортировка', () => {
  it('числа сортируются как числа, а не как строки', () => {
    const rows = [row({ id: 2, data: { amount: 90 } }), row({ id: 1, data: { amount: 1000 } })];
    const asc = sortRows(rows, col('f:amount'), 'asc');
    expect(asc.map((r) => r.id)).toEqual([2, 1]);
  });

  it('строки сортируются по-русски', () => {
    const rows = [row({ id: 1, title: 'Ёлка' }), row({ id: 2, title: 'Абажур' }), row({ id: 3, title: 'Яблоко' })];
    expect(sortRows(rows, col('title'), 'asc').map((r) => r.id)).toEqual([2, 1, 3]);
  });

  it('пустые значения всегда внизу — и по возрастанию, и по убыванию', () => {
    const rows = [
      row({ id: 1, dueAt: null }),
      row({ id: 2, dueAt: '2026-05-01T00:00:00.000Z' }),
      row({ id: 3, dueAt: '2026-01-01T00:00:00.000Z' }),
    ];
    expect(sortRows(rows, col('due'), 'asc').map((r) => r.id)).toEqual([3, 2, 1]);
    expect(sortRows(rows, col('due'), 'desc').map((r) => r.id)).toEqual([2, 3, 1]);
  });

  it('исходный массив не изменяется', () => {
    const rows = [row({ id: 2 }), row({ id: 1 })];
    sortRows(rows, col('id'), 'asc');
    expect(rows.map((r) => r.id)).toEqual([2, 1]);
  });

  it('без выбранной колонки порядок сохраняется', () => {
    const rows = [row({ id: 5 }), row({ id: 3 })];
    expect(sortRows(rows, null, 'asc').map((r) => r.id)).toEqual([5, 3]);
  });

  it('статус берётся с запасным источником из Planfix', () => {
    const r = row({ data: { _planfixStatus: { id: 2, name: 'В работе', color: null, isActive: true } } });
    expect(sortValue(r, col('status'))).toBe('в работе');
  });
});

describe('колонки: сортировка на сервере', () => {
  it('ключ колонки переводится в поле сервера: «Срок» — это dueAt, а не due', () => {
    expect(serverSortField('due')).toBe('dueAt');
    expect(serverSortField('created')).toBe('createdAt');
    expect(serverSortField('id')).toBe('id');
    expect(serverSortField('title')).toBe('title');
    expect(serverSortField('status')).toBe('status');
    expect(serverSortField('f:amount')).toBe('data.amount');
    // Срок ответа обращения сортирует сервер по всей базе (AVA-61420).
    expect(serverSortField('answerBy')).toBe('slaDeadlineAt');
  });

  it('имена людей, проектов и контрагентов сервер не сортирует — остаются браузеру', () => {
    for (const key of ['counterparty', 'project', 'assignees', 'team', 'f:bad-key', 'неизвестно']) {
      expect(serverSortField(key)).toBeNull();
    }
  });
});

describe('колонки обращения — очередь, а не сроки задач', () => {
  const ticketCols = allColumns([], 'ticket');
  const keys = ticketCols.map((c) => c.key);

  it('у обращения есть «Клиент», «Ответить до», «Время реакции»; у задачи — нет', () => {
    expect(keys).toEqual(expect.arrayContaining(['client', 'answerBy', 'reaction']));
    expect(allColumns([]).map((c) => c.key)).not.toContain('answerBy');
  });

  it('сортировка: срок ответа — по времени, время реакции — по секундам, пустые вниз', () => {
    const col = (key: string) => ticketCols.find((c) => c.key === key)!;
    expect(sortValue(row({ slaDeadlineAt: '2026-10-14T10:00:00Z' }), col('answerBy'))).toBe(Date.parse('2026-10-14T10:00:00Z'));
    expect(sortValue(row({ slaDeadlineAt: null }), col('answerBy'))).toBe(Number.POSITIVE_INFINITY);
    expect(sortValue(row({ createdAt: '2026-10-14T10:00:00Z', takenAt: '2026-10-14T10:05:00Z' }), col('reaction'))).toBe(300);
    expect(sortValue(row({ contactName: 'Иван' }), col('client'))).toBe('иван');
  });

  it('по умолчанию видно, сколько ждёт клиент, а время реакции — по выбору (AVA-61414)', () => {
    expect(TICKET_DEFAULT_VISIBLE).toContain('waiting');
    expect(TICKET_DEFAULT_VISIBLE).not.toContain('reaction');
    expect(keys).toContain('reaction');
  });

  it('по умолчанию шесть колонок: номер — внутри обращения, организация — под клиентом (AVA-61416)', () => {
    expect([...TICKET_DEFAULT_VISIBLE]).toEqual(['title', 'waiting', 'client', 'status', 'assignees', 'answerBy']);
    expect(keys).toEqual(expect.arrayContaining(['id', 'counterparty']));
  });

  it('шесть колонок обращения помещаются в таблицу на экране 1280 px (около 998 px)', () => {
    const width = TICKET_DEFAULT_VISIBLE.reduce((sum, key) => sum + ticketCols.find((c) => c.key === key)!.width, 0);
    expect(width).toBeLessThanOrEqual(990);
    expect(ticketCols.find((c) => c.key === 'title')!.title).toBe('Обращение');
  });

  it('ширины обращения не меняют колонок задач', () => {
    const task = allColumns([]);
    expect(task.find((c) => c.key === 'title')!.width).toBe(320);
    expect(task.find((c) => c.key === 'status')!.width).toBe(160);
  });

  it('колонки списка сделок с суммой, вероятностью и источником помещаются на экране 1440 px без обрезки «Срок» и «Статус» (C7-02)', () => {
    const dealCols = allColumns([
      { id: 1, key: 'amount', name: 'Сумма', type: 'money', options: {} },
      { id: 2, key: 'probability', name: 'Вероятность, %', type: 'number', options: {} },
      { id: 3, key: 'source', name: 'Источник', type: 'list', options: {} },
    ], 'deal');
    const due = dealCols.find((c) => c.key === 'due')!;
    const status = dealCols.find((c) => c.key === 'status')!;
    expect(due.width).toBeGreaterThanOrEqual(108);
    expect(due.minWidth).toBeGreaterThanOrEqual(108);
    expect(status.width).toBeGreaterThanOrEqual(142);
    expect(status.minWidth).toBeGreaterThanOrEqual(142);

    const keysWithSource = ['id', 'title', 'f:amount', 'f:probability', 'f:source', 'counterparty', 'status', 'assignees', 'due'];
    const totalWithSource = keysWithSource.reduce((sum, key) => sum + dealCols.find((c) => c.key === key)!.width, 0);
    expect(totalWithSource + 40).toBeLessThanOrEqual(1142);

    const ticketStatus = ticketCols.find((c) => c.key === 'status')!;
    expect(ticketStatus.width).toBeGreaterThanOrEqual(148);
    expect(ticketStatus.minWidth).toBeGreaterThanOrEqual(148);
  });

  it('«Ждёт» сортирует по моменту, с которого клиент ждёт: дольше ждущие — первыми, не ждущие — вниз', () => {
    const col = ticketCols.find((c) => c.key === 'waiting')!;
    const waiting = row({ objectTypeKey: 'ticket', clientWaitingSince: '2026-11-22T09:00:00Z' });
    expect(sortValue(waiting, col)).toBe(Date.parse('2026-11-22T09:00:00Z'));
    const answered = row({ objectTypeKey: 'ticket', clientWaitingSince: null, assignees: [{ id: 7, name: 'Анна', role: 'assignee' }] } as Partial<RecordFull>);
    expect(sortValue(answered, col)).toBe(Number.POSITIVE_INFINITY);
  });

  it('у обращения поле называется «Организация», как в карточке; у остальных — «Контрагент»', () => {
    expect(ticketCols.find((c) => c.key === 'counterparty')!.title).toBe('Организация');
    expect(allColumns([]).find((c) => c.key === 'counterparty')!.title).toBe('Контрагент');
  });

  it('сортировка «Клиент» учитывает название контрагента, если контакт не указан (#775)', () => {
    const clientCol = ticketCols.find((c) => c.key === 'client')!;
    const rows = [
      row({ id: 1, contactName: null, counterpartyName: 'Яков' }),
      row({ id: 2, contactName: null, counterpartyName: 'Анна' }),
      row({ id: 3, contactName: null, counterpartyName: 'Борис' }),
    ];
    expect(sortRows(rows, clientCol, 'asc').map((r) => r.id)).toEqual([2, 3, 1]);
    expect(sortRows(rows, clientCol, 'desc').map((r) => r.id)).toEqual([1, 3, 2]);

    // Смешанный список: контакты и контрагенты сортируются вместе, совсем пустые — всегда внизу.
    const mixed = [
      row({ id: 10, contactName: null, counterpartyName: null }),
      row({ id: 11, contactName: 'Виктор', counterpartyName: 'ООО Альфа' }),
      row({ id: 12, contactName: null, counterpartyName: 'Анна' }),
      row({ id: 13, contactName: null, counterpartyName: 'Яков' }),
    ];
    expect(sortRows(mixed, clientCol, 'asc').map((r) => r.id)).toEqual([12, 11, 13, 10]);
    expect(sortRows(mixed, clientCol, 'desc').map((r) => r.id)).toEqual([13, 11, 12, 10]);

    // Если показана отдельная колонка «Организация», «Клиент» сортируется только по контакту.
    expect(sortValue(row({ contactName: null, counterpartyName: 'Анна' }), clientCol, { clientFallbackToCounterparty: false })).toBe('');
    expect(sortValue(row({ contactName: 'Иван', counterpartyName: 'Анна' }), clientCol, { clientFallbackToCounterparty: false })).toBe('иван');
  });
});

describe('колонки по умолчанию без двойников (жучок №138)', () => {
  it('«Все телефоны» не встаёт рядом с «Телефоном», «Организация» — рядом с «Контрагентом»', () => {
    const filled = ['f:phone', 'f:phones', 'f:organization', 'f:email', 'f:group'];
    expect(defaultFieldColumns(filled, ['id', 'title', 'counterparty'])).toEqual(['f:phone', 'f:email', 'f:group']);
  });

  it('нет главной колонки — двойник показывается', () => {
    expect(defaultFieldColumns(['f:phones', 'f:organization'], ['id', 'title'])).toEqual(['f:phones', 'f:organization']);
  });
});
