import { describe, it, expect } from 'vitest';
import {
  planfixStatus, statusName, statusColor, statusKeyOf, isOpen, isListedActive, contractTermIssue,
  assigneeNames, contractNo, bestIdentifier, dueBucket, fillRate, shortDate, saleTitle, formatRub, titleAside,
} from './list-model';
import type { RecordFull, StatusRow } from '../api';

/**
 * Правила чтения значений строки списка. Главное требование: если системное поле
 * пусто, но значение приехало из Planfix в data._planfix*, оно ДОЛЖНО показаться —
 * иначе список выглядит пустым при непустой базе (ровно это и было у 699 договоров).
 */
function makeRow(patch: Partial<RecordFull> = {}): RecordFull {
  return {
    id: 1, title: 'Договор № 33 от 23-08-2022',
    statusKey: null, statusName: null, statusColor: null, statusId: null,
    teamId: null, teamName: null, data: {}, assignees: [],
    startAt: null, dueAt: null, createdAt: '2026-01-01T00:00:00.000Z',
    objectTypeId: 1, objectTypeKey: 'contract', objectTypeName: 'Договор',
    projectId: null, counterpartyId: null, parentId: null,
    counterpartyName: null, projectName: null, parentTitle: null,
    authorId: null, updatedAt: null,
    ...patch,
  } as RecordFull;
}

const STATUSES: StatusRow[] = [
  { id: 1, key: 'creating', name: 'Создание', color: '#888', active: true, is_initial: true, wip_limit: null },
  { id: 2, key: 'finished', name: 'Завершён', color: '#333', active: false, is_initial: false, wip_limit: null },
];

const PF_DONE = { id: 3, name: 'Завершенная', color: '#5B7F26', isActive: false };
const PF_WORK = { id: 2, name: 'В работе', color: '#3377C3', isActive: true };

describe('list-model: значения строки с запасным источником из Planfix', () => {
  it('берёт имя статуса из Planfix, когда системный статус пуст', () => {
    const row = makeRow({ data: { _planfixStatus: PF_WORK } });
    expect(statusName(row)).toBe('В работе');
    expect(statusColor(row)).toBe('#3377C3');
  });

  it('системный статус имеет приоритет над Planfix', () => {
    const row = makeRow({ statusName: 'Подписан', statusColor: '#111', data: { _planfixStatus: PF_WORK } });
    expect(statusName(row)).toBe('Подписан');
    expect(statusColor(row)).toBe('#111');
  });

  it('ключ статуса для непере­несённых строится из id Planfix — фильтр перестаёт быть пустым', () => {
    expect(statusKeyOf(makeRow({ data: { _planfixStatus: PF_DONE } }))).toBe('pf:3');
    expect(statusKeyOf(makeRow({ statusKey: 'signed' }))).toBe('signed');
    expect(statusKeyOf(makeRow())).toBe('∅');
  });

  it('закрытость записи определяется по системному статусу, иначе по признаку Planfix', () => {
    expect(isOpen(makeRow({ statusKey: 'finished' }), STATUSES)).toBe(false);
    expect(isOpen(makeRow({ statusKey: 'creating' }), STATUSES)).toBe(true);
    expect(isOpen(makeRow({ data: { _planfixStatus: PF_DONE } }), STATUSES)).toBe(false);
    expect(isOpen(makeRow({ data: { _planfixStatus: PF_WORK } }), STATUSES)).toBe(true);
  });

  it('запись без статуса считается живой — незнание не повод её прятать', () => {
    expect(isOpen(makeRow(), STATUSES)).toBe(true);
  });

  it('исход сделки исключает активный этап из рабочих, не меняя другие типы', () => {
    const status = { ...STATUSES[0]!, key: 'finished', active: true, outcome: 'won' as const };
    const row = makeRow({ objectTypeKey: 'deal', statusKey: status.key });
    expect(isListedActive(row, [status])).toBe(false);
    expect(isListedActive({ ...row, objectTypeKey: 'task' }, [status])).toBe(true);
    expect(isListedActive(row, [])).toBe(true);
  });

  it('в реестре договоров показывает только действующие, а подготовку и подписание оставляет в остальных', () => {
    const active = makeRow({ statusKey: 'active' });
    expect(isListedActive(active, STATUSES)).toBe(true);
    expect(isListedActive(makeRow({ statusKey: 'creating' }), STATUSES)).toBe(false);
    expect(isListedActive(makeRow({ statusKey: 'signing' }), STATUSES)).toBe(false);
    expect(isListedActive(makeRow({ statusKey: 'finished' }), STATUSES)).toBe(false);
    expect(isListedActive(makeRow({ data: { _planfixStatus: { id: 199, name: 'Действующий договор', isActive: true } } }), STATUSES)).toBe(true);
    expect(isListedActive(makeRow({ statusKey: null, data: { _planfixStatus: PF_WORK } }), STATUSES)).toBe(false);
  });

  it('помечает действующий договор с истёкшим или отсутствующим сроком, не закрывая его автоматически', () => {
    const now = new Date('2026-10-01T12:00:00');
    expect(contractTermIssue(makeRow({ statusKey: 'active', data: { end: '2025-09-30' } }), now)).toBe('expired');
    expect(contractTermIssue(makeRow({ statusKey: 'active', data: { end: '2026-10-01' } }), now)).toBeNull();
    expect(contractTermIssue(makeRow({ statusKey: 'active', data: {} }), now)).toBe('missing');
    expect(contractTermIssue(makeRow({ statusKey: 'finished', data: {} }), now)).toBeNull();
  });

  it('истёк — только если прошла позднейшая из дат «Окончание» и «Срок» (жучки №126, №153)', () => {
    const now = new Date('2026-10-01T12:00:00');
    // «Окончание» из ссылки на закон (06.04.2016), а срок договора — 2027 год: действует.
    expect(contractTermIssue(makeRow({ statusKey: 'active', data: { end: '2016-04-06' }, dueAt: '2027-03-01T09:00:00.000Z' }), now)).toBeNull();
    // Оба в прошлом — истёк.
    expect(contractTermIssue(makeRow({ statusKey: 'active', data: { end: '2016-04-06' }, dueAt: '2025-06-26T09:00:00.000Z' }), now)).toBe('expired');
    // Только «Срок» (перенесённые договоры) — по нему.
    expect(contractTermIssue(makeRow({ statusKey: 'active', dueAt: '2024-11-22T09:00:00.000Z' }), now)).toBe('expired');
    // «Окончание» с временем тоже читается.
    expect(contractTermIssue(makeRow({ statusKey: 'active', data: { end: '2027-01-01T00:00:00Z' } }), now)).toBeNull();
  });

  it('возвращает только имена исполнителей без участников и наблюдателей', () => {
    const row = makeRow({
      assignees: [
        { id: 1, name: 'Иван Соколов', role: 'assignee' },
        { id: 2, name: 'Оператор', role: 'participant' },
        { id: 3, name: 'Сергей Волков', role: 'assignee' },
      ],
    });
    expect(assigneeNames(row)).toEqual(['Иван Соколов', 'Сергей Волков']);
  });

  it('номер договора распознаётся в названии, если поля нет', () => {
    expect(contractNo(makeRow(), null)).toBe('33');
    expect(contractNo(makeRow({ data: { number: 'Д-2026-100' } }), 'number')).toBe('Д-2026-100');
    expect(contractNo(makeRow({ title: 'Договор с Альфа' }), null)).toBeNull();
  });

  it('в рейле показывается первое различающее значение и пропускается ось группировки', () => {
    const row = makeRow({ projectName: 'ДОГОВОРЫ УЦ', data: { _planfixStatus: PF_DONE } });
    expect(bestIdentifier(row, 'none')).toBe('ДОГОВОРЫ УЦ');
    // при группировке по проекту дублировать проект в строке бессмысленно
    expect(bestIdentifier(row, 'project')).toBe('Завершенная');
    // контрагент важнее всего, когда он появится
    expect(bestIdentifier(makeRow({ counterpartyName: 'ООО «ТехРесурс»' }), 'project')).toBe('ООО «ТехРесурс»');
  });

  it('не дублирует заголовок: если название и есть контрагент, берётся следующее значение', () => {
    const row = makeRow({
      title: 'ГБУ «Северная ЦРБ»',
      counterpartyName: 'ГБУ "Северная ЦРБ"',
      projectName: 'ДОГОВОРЫ УЦ',
    });
    expect(bestIdentifier(row, 'none')).toBe('ДОГОВОРЫ УЦ');
  });

  it('когда показывать нечего — возвращает null, а не прочерк', () => {
    expect(bestIdentifier(makeRow({ title: 'Просто договор' }), 'none')).toBeNull();
  });

  it('номер из НАЗВАНИЯ второй строкой не выводится — он уже в первой', () => {
    // Проект «Реконструкция № 33 участка» получал подпись «№ 33», переписанную
    // из собственного заголовка: строка есть, сведений в ней нет.
    const row = makeRow({ title: 'Реконструкция № 33 участка', projectName: null });
    expect(bestIdentifier(row, 'none')).toBeNull();
  });

  it('номер из настоящего поля показывается', () => {
    const row = makeRow({ title: 'Поставка оборудования', data: { number: 'Д-2026-100' } });
    expect(bestIdentifier(row, 'none', 'number')).toBe('№ Д-2026-100');
  });

  it('срок раскладывается по корзинам', () => {
    const day = 86_400_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const noon = new Date(); noon.setHours(12, 0, 0, 0);
    expect(dueBucket(null)).toBe('none');
    expect(dueBucket(iso(noon.getTime() - 2 * day))).toBe('overdue');
    expect(dueBucket(iso(noon.getTime()))).toBe('today');
    expect(dueBucket(iso(noon.getTime() + 3 * day))).toBe('week');
    expect(dueBucket(iso(noon.getTime() + 30 * day))).toBe('future');
  });

  it('заполненность поля считается по видимым строкам — на ней держится авто-скрытие колонок', () => {
    const rows = [makeRow({ projectName: 'A' }), makeRow({ projectName: null }), makeRow({ projectName: 'B' })];
    expect(fillRate(rows, (r) => r.projectName)).toBeCloseTo(2 / 3);
    expect(fillRate(rows, (r) => r.counterpartyName)).toBe(0);
    expect(fillRate([], (r: RecordFull) => r.title)).toBe(0);
  });

  it('короткая дата опускает год только для текущего года', () => {
    const year = new Date().getFullYear();
    expect(shortDate(`${year}-09-12T10:00:00.000Z`)).toMatch(/^\d{2}\.09$/);
    expect(shortDate('2022-08-23T10:00:00.000Z')).toBe('23.08.22');
    expect(shortDate(null)).toBe('');
  });

  it('битый _planfixStatus не роняет разбор', () => {
    expect(planfixStatus(makeRow({ data: { _planfixStatus: 'мусор' } }))).toBeNull();
    expect(planfixStatus(makeRow({ data: { _planfixStatus: { id: 1 } } }))).toBeNull();
  });
});

describe('list-model: что продаём вместо названия организации', () => {
  it('берёт вид договора — это и есть предмет продажи', () => {
    expect(saleTitle(makeRow({ title: 'ГБУ «Северная ЦРБ»', data: { kind: 'КриптоПро' } })))
      .toBe('КриптоПро');
  });

  it('без вида берёт первую позицию номенклатуры', () => {
    const row = makeRow({ title: 'ГБОУ Школа №12', data: { items: ['КриптоПро CSP 5.0 бессрочная лицензия', 'Токен'] } });
    expect(saleTitle(row)).toBe('КриптоПро CSP 5.0 бессрочная лицензия');
  });

  it('слишком короткая позиция не считается предметом', () => {
    expect(saleTitle(makeRow({ title: 'Альфа', data: { items: ['Токен'] } }))).toBe('Альфа');
  });

  it('длинный предмет обрезается по границе слова, а не посреди него', () => {
    const long = 'предоставление неисключительного права использования программы для электронных вычислительных машин';
    const out = saleTitle(makeRow({ data: { subject: long } }));
    expect(out.endsWith('…')).toBe(true);
    expect(out.length).toBeLessThanOrEqual(71);
    // Последнее слово должно быть целым: за ним в исходном тексте идёт пробел.
    const body = out.slice(0, -1);
    expect(long.startsWith(body)).toBe(true);
    expect(long[body.length]).toBe(' ');
  });

  it('когда данных нет — остаётся исходное название, а не пустота', () => {
    expect(saleTitle(makeRow({ title: 'Договор с Альфа' }))).toBe('Договор с Альфа');
    expect(saleTitle(makeRow({ title: '' }))).toBe('(без названия)');
  });
});

describe('dueBucket и завершённые записи', () => {
  const day = 86_400_000;
  const iso = (t: number): string => new Date(t).toISOString();
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);

  it('завершённая запись со сроком в прошлом — «Завершено», а не «Просрочено»', () => {
    const past = iso(noon.getTime() - 5 * day);
    expect(dueBucket(past)).toBe('overdue');
    expect(dueBucket(past, true)).toBe('done');
  });

  it('завершённая без срока тоже «Завершено»: работа закрыта, долга нет', () => {
    expect(dueBucket(null, true)).toBe('done');
  });

  it('незавершённая считается по дате, как раньше', () => {
    expect(dueBucket(iso(noon.getTime() + 3 * day), false)).toBe('week');
  });
});

describe('жучки QA 15.10.2026: список и карточка', () => {
  it('№89: у контрагента название, а не вид организации «Компания»', () => {
    expect(saleTitle(makeRow({ objectTypeKey: 'counterparty', title: 'ФБУ «Ростест-Москва»', data: { kind: 'Компания' } })))
      .toBe('ФБУ «Ростест-Москва»');
  });
  it('№90: «Срок» договора засчитывается как дата окончания, если «Окончание» пусто', () => {
    const now = new Date('2026-10-16T12:00:00');
    expect(contractTermIssue(makeRow({ statusKey: 'active', dueAt: '2024-08-31T00:00:00Z', data: {} }), now)).toBe('expired');
    expect(contractTermIssue(makeRow({ statusKey: 'active', dueAt: '2027-03-31T00:00:00Z', data: {} }), now)).toBeNull();
  });
});

describe('сумма в рублях (жучок №169)', () => {
  // Intl в ru-RU разделяет разряды неразрывным пробелом.
  const plain = (v: string) => v.replace(/\u00a0/g, ' ');
  it('копейки — ровно две цифры, а не «,1»', () => {
    expect(plain(formatRub(4562459.1))).toBe('4 562 459,10 ₽');
  });
  it('целая сумма — без копеек', () => {
    expect(plain(formatRub(150000))).toBe('150 000 ₽');
  });
  it('хвост сложения дробей округляется до копейки', () => {
    expect(plain(formatRub(0.1 + 0.2))).toBe('0,30 ₽');
    expect(plain(formatRub(99.999))).toBe('100 ₽');
  });
});

describe('list-model: контакт с ником-заглушкой (жучок №199)', () => {
  it('вместо «🧟» в строке — «Без имени · телефон», настоящее имя как есть', () => {
    expect(saleTitle(makeRow({ objectTypeKey: 'contact', title: '🧟', data: { phone: '79000000055' } })))
      .toBe('Без имени · 79000000055');
    expect(saleTitle(makeRow({ objectTypeKey: 'contact', title: 'Елена Петрова', data: {} }))).toBe('Елена Петрова');
  });
});

describe('одно название договора во всех видах (жучок №224)', () => {
  // #40958: название «УФНС по региону», вид «Secret Net Studio».
  const contract = makeRow({ id: 40958, title: 'УФНС по региону', data: { kind: 'Secret Net Studio' } });

  it('узкий список под видом показывает название договора, а не теряет организацию', () => {
    expect(saleTitle(contract)).toBe('Secret Net Studio');
    expect(bestIdentifier(contract, 'none')).toBe('УФНС по региону');
  });

  it('контрагент — первым, название, совпавшее с ним, второй раз не выводится', () => {
    const row = { ...contract, counterpartyName: 'Управление ФНС по региону' };
    expect(bestIdentifier(row, 'none')).toBe('Управление ФНС по региону');
    expect(titleAside(row)).toBe('Управление ФНС по региону');
  });

  it('доска: подпись — контрагент или название; без вида подписи нет', () => {
    expect(titleAside(contract)).toBe('УФНС по региону');
    expect(titleAside(makeRow({ title: 'Договор с Альфа' }))).toBeNull();
    expect(titleAside(makeRow({ objectTypeKey: 'deal', title: 'Сделка', data: { kind: 'X' } }))).toBeNull();
  });

  it('у контакта-заглушки подписью не становится сам ник', () => {
    const row = makeRow({ objectTypeKey: 'contact', title: '🧟', data: { phone: '79000000055' } });
    expect(bestIdentifier(row, 'none')).not.toBe('🧟');
  });
});
