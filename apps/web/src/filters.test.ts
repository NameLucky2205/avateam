// Какие пресеты показывать в разделе: набор зависит от того, работа это или справочник.
import { describe, test, expect } from 'vitest';
import { defaultFilterIdFor, systemFiltersFor } from './filters';

const ids = (key: string, base?: string): string[] => systemFiltersFor(key, base).map((f) => f.id);

describe('systemFiltersFor', () => {
  test('у задач — сроки и долги', () => {
    const list = ids('task', 'task');
    expect(list).toContain('today');
    expect(list).toContain('overdue');
    expect(list).toContain('my-debts');
  });

  test('у сделок — исходы воронки вместо сроков', () => {
    const list = ids('deal', 'task');
    expect(list).toContain('won');
    expect(list).toContain('lost');
    expect(list).not.toContain('today');
  });

  test('договор ведёт себя как задача: base важнее ключа', () => {
    expect(ids('contract', 'task')).toContain('overdue');
  });

  test('у обращения — очередь и линии ТП вместо сроков: срока у обращения нет, его ведёт SLA', () => {
    const list = ids('ticket', 'task');
    expect(list.slice(0, 5)).toEqual(['all', 'queue', 'line-1', 'line-2', 'mine-open']);
    expect(list).not.toContain('overdue');
    expect(list).not.toContain('today');
  });

  test('«ждут нашего ответа» не путается со статусом «Ждёт клиента» (жучок №140)', () => {
    // «Ждут ответа» = 4 при десятках в «Ждёт клиента» читалось как сломанный
    // счётчик: пресет — где последнее слово за клиентом, статус — где ждём мы.
    const waiting = systemFiltersFor('ticket', 'task').find((f) => f.id === 'waiting');
    expect(waiting?.name).toBe('Ждут нашего ответа');
  });

  test('справочник не показывает «Открытые», «Завершённые» и «Без исполнителя»', () => {
    const list = ids('contact', 'contact');
    expect(list).toEqual(['all', 'mine', 'delete-requested']);
  });

  test('«На удаление» есть у каждого типа — пометить можно любую запись (жучки №163, №172)', () => {
    for (const [key, base] of [['task', 'task'], ['deal', 'task'], ['ticket', 'task'], ['contact', 'contact'], ['counterparty', 'contact'], ['project', 'project']]) {
      expect(ids(key!, base)).toContain('delete-requested');
    }
  });

  test('«Все» всегда первым — это вид по умолчанию', () => {
    for (const [key, base] of [['task', 'task'], ['deal', 'task'], ['contact', 'contact'], ['project', 'project']]) {
      expect(ids(key!, base)[0]).toBe('all');
    }
  });

  test('незнакомый тип получает общий набор, а не пустой список', () => {
    expect(ids('whatever', 'whatever').length).toBeGreaterThan(1);
  });
});

import { matchesFilter } from './filters';

describe('matchesFilter — исполнитель, а не участник', () => {
  const ctx = { userId: 7, statuses: [{ key: 'new', active: true }], now: new Date('2026-10-12T10:00:00Z') };
  const rec = (assignees: { id: number; role?: string }[]) =>
    ({ statusKey: 'new', assignees, dueAt: null, data: {}, title: 'x' });

  test('участники линии не делают обращение «назначенным» и не попадают в «Мои»', () => {
    const queued = rec([{ id: 7, role: 'participant' }, { id: 8, role: 'participant' }]);
    expect(matchesFilter(queued, { unassigned: true }, ctx)).toBe(true);
    expect(matchesFilter(queued, { mine: true }, ctx)).toBe(false);
  });

  test('исполнитель — назначено; запись без роли — по-старому исполнитель', () => {
    expect(matchesFilter(rec([{ id: 7, role: 'assignee' }]), { mine: true }, ctx)).toBe(true);
    expect(matchesFilter(rec([{ id: 7 }]), { unassigned: true }, ctx)).toBe(false);
  });
});

describe('matchesFilter — «Ждут ответа»', () => {
  const ctx = { userId: 1, statuses: [], now: new Date('2026-10-14T10:00:00Z') } as unknown as Parameters<typeof matchesFilter>[2];
  test('проходит только обращение с неотвеченным сообщением клиента', () => {
    const base = { id: 1, title: 'x', assignees: [], data: {} } as unknown as Parameters<typeof matchesFilter>[0];
    expect(matchesFilter({ ...base, clientWaitingSince: '2026-10-14T09:00:00Z' } as typeof base, { clientWaiting: true }, ctx)).toBe(true);
    expect(matchesFilter({ ...base, clientWaitingSince: null } as typeof base, { clientWaiting: true }, ctx)).toBe(false);
  });
});

describe('matchesFilter — «Очередь» без обращений из Planfix', () => {
  const ctx = { userId: 1, statuses: [{ key: 'new', active: true }], now: new Date('2026-10-16T10:00:00Z') };
  const rec = (data: Record<string, unknown>) => ({ statusKey: 'new', assignees: [], dueAt: null, data, title: 'x' });
  test('перенесённое обращение в очередь не попадает, новое — попадает', () => {
    expect(matchesFilter(rec({ _planfixId: 56947 }), { unassigned: true, notLegacy: true }, ctx)).toBe(false);
    expect(matchesFilter(rec({}), { unassigned: true, notLegacy: true }, ctx)).toBe(true);
  });
});

describe('matchesFilter — «На удаление»', () => {
  const ctx = { userId: 1, statuses: [], now: new Date('2026-10-18T10:00:00Z') };
  test('проходит только помеченная запись', () => {
    const base = { statusKey: null, assignees: [], dueAt: null, data: {}, title: 'x' };
    expect(matchesFilter({ ...base, deleteRequestedAt: '2026-10-18T09:00:00Z' }, { deleteRequested: true }, ctx)).toBe(true);
    expect(matchesFilter({ ...base, deleteRequestedAt: null }, { deleteRequested: true }, ctx)).toBe(false);
  });
});

describe('«Очередь» без влитых дублей (GitLab #90)', () => {
  const ctx = { userId: 1, statuses: [{ key: 'new', active: true }], now: new Date('2026-10-19T10:00:00Z') };
  const queue = systemFiltersFor('ticket', 'task').find((f) => f.id === 'queue')!.conditions;
  const rec = (deleteRequestedAt: string | null) =>
    ({ statusKey: 'new', assignees: [], dueAt: null, data: {}, title: 'x', deleteRequestedAt });
  test('обращение «На удаление» — например, влитое в другое без права удаления — из очереди уходит', () => {
    expect(queue.notDeleteRequested).toBe(true);
    expect(matchesFilter(rec('2026-10-19T09:00:00Z'), queue, ctx)).toBe(false);
    expect(matchesFilter(rec(null), queue, ctx)).toBe(true);
  });
});

describe('пресет, с которого открывается раздел', () => {
  test('обращения открываются на «Открытых»: «Все» у них теперь включает завершённые (AVA-61414)', () => {
    expect(defaultFilterIdFor('ticket')).toBe('open');
    expect(systemFiltersFor('ticket', 'task').some((f) => f.id === defaultFilterIdFor('ticket'))).toBe(true);
  });

  test('остальные разделы по-прежнему открываются на «Все»', () => {
    for (const key of ['task', 'deal', 'contact', 'project']) expect(defaultFilterIdFor(key)).toBe('all');
  });

  test('обращения подбирают стартовый пресет по роли (1-я / 2-я линия / разработка)', () => {
    expect(defaultFilterIdFor('ticket', { roleKey: 'support-l1' })).toBe('line-1');
    expect(defaultFilterIdFor('ticket', { isSupportL1: true })).toBe('line-1');
    expect(defaultFilterIdFor('ticket', { roleName: 'Техподдержка 1-я линия' })).toBe('line-1');
    expect(defaultFilterIdFor('ticket', { roleKey: 'support-l2' })).toBe('line-2');
    expect(defaultFilterIdFor('ticket', { isSupportL2: true })).toBe('line-2');
    expect(defaultFilterIdFor('ticket', { roleName: 'Инженер 2-я линия' })).toBe('line-2');
    expect(defaultFilterIdFor('ticket', { roleKey: 'dev-role' })).toBe('mine-open');
    expect(defaultFilterIdFor('ticket', { isDev: true })).toBe('mine-open');
    expect(defaultFilterIdFor('ticket', { roleName: 'Разработчик' })).toBe('mine-open');
    expect(defaultFilterIdFor('ticket', { roleName: 'Developer' })).toBe('mine-open');
    expect(defaultFilterIdFor('ticket', { roleName: 'Senior Developer' })).toBe('mine-open');
    expect(defaultFilterIdFor('ticket', { roleName: 'Support · Tier 1' })).toBe('line-1');
    expect(defaultFilterIdFor('ticket', { roleName: 'Support · Tier 2' })).toBe('line-2');
    expect(defaultFilterIdFor('ticket', { roleName: 'Tier-2 Engineer' })).toBe('line-2');
    expect(defaultFilterIdFor('ticket', { roleName: 'Tier 20 Analyst' })).toBe('open');
    expect(defaultFilterIdFor('ticket', { roleName: 'Администратор' })).toBe('open');
    expect(defaultFilterIdFor('ticket', { roleName: 'Administrator' })).toBe('open');
    expect(defaultFilterIdFor('task', { roleKey: 'support-l2' })).toBe('all');
  });
});

describe('исключение записей «На удаление» из всех рабочих очередей и фильтров', () => {
  test('рабочие пресеты обращений, задач и сделок требуют notDeleteRequested, а «Все» и «На удаление» — нет', () => {
    const ticket = new Map(systemFiltersFor('ticket', 'task').map((f) => [f.id, f.conditions]));
    for (const id of ['queue', 'line-1', 'line-2', 'mine-open', 'waiting', 'sla-overdue', 'open']) {
      expect(ticket.get(id)?.notDeleteRequested, `ticket:${id}`).toBe(true);
    }
    expect(ticket.get('all')).toEqual({});
    expect(ticket.get('delete-requested')).toEqual({ deleteRequested: true });

    const task = new Map(systemFiltersFor('task', 'task').map((f) => [f.id, f.conditions]));
    for (const id of ['mine', 'open', 'unassigned', 'today', 'yesterday', 'my-debts', 'overdue', 'week']) {
      expect(task.get(id)?.notDeleteRequested, `task:${id}`).toBe(true);
    }
    expect(task.get('all')).toEqual({});

    const deal = new Map(systemFiltersFor('deal', 'task').map((f) => [f.id, f.conditions]));
    for (const id of ['mine', 'open', 'unassigned', 'in-progress', 'yesterday', 'my-debts', 'won', 'lost']) {
      expect(deal.get(id)?.notDeleteRequested, `deal:${id}`).toBe(true);
    }
    expect(deal.get('all')).toEqual({});
  });

  test('matchesFilter фильтрует по supportLine (отсутствующее значение = 1-я линия)', () => {
    const ctx = { userId: 1, statuses: [{ key: 'new', active: true }], now: new Date('2026-12-14T10:00:00Z') };
    const rec = (data: Record<string, unknown>) => ({ statusKey: 'new', assignees: [], dueAt: null, data, title: 'x' });
    expect(matchesFilter(rec({}), { supportLine: 'l1' }, ctx)).toBe(true);
    expect(matchesFilter(rec({ support_line: 'l1' }), { supportLine: 'l1' }, ctx)).toBe(true);
    expect(matchesFilter(rec({ support_line: 'l2' }), { supportLine: 'l1' }, ctx)).toBe(false);
    expect(matchesFilter(rec({ support_line: 'l2' }), { supportLine: 'l2' }, ctx)).toBe(true);
    expect(matchesFilter(rec({}), { supportLine: 'l2' }, ctx)).toBe(false);
  });
});

describe('пресет «Просроченные» у обращений (AVA-61420)', () => {
  test('открытые свои обращения с прошедшим сроком ответа, без перенесённых и помеченных на удаление', () => {
    const overdue = systemFiltersFor('ticket', 'task').find((f) => f.id === 'sla-overdue');
    expect(overdue?.name).toBe('Просроченные');
    expect(overdue?.conditions).toEqual({ statusState: 'open', slaOverdue: true, notLegacy: true, notDeleteRequested: true });
  });

  test('в браузере отбирает так же, как сервер: срок раньше текущего момента', () => {
    const ctx = { userId: 7, statuses: [{ key: 'new', active: true }], now: new Date('2026-11-23T01:00:00Z') };
    const rec = (slaDeadlineAt: string | null) => ({ statusKey: 'new', assignees: [], dueAt: null, data: {}, title: 'x', slaDeadlineAt });
    expect(matchesFilter(rec('2026-11-23T00:59:00Z'), { slaOverdue: true }, ctx)).toBe(true);
    expect(matchesFilter(rec('2026-11-23T01:30:00Z'), { slaOverdue: true }, ctx)).toBe(false);
    expect(matchesFilter(rec(null), { slaOverdue: true }, ctx)).toBe(false);
  });
});
