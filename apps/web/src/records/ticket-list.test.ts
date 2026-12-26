import { describe, expect, it, vi } from 'vitest';
import type { RecordFull } from '../api';

// Модуль api при загрузке читает сессию из localStorage; здесь сеть не нужна.
vi.mock('../api', () => ({ api: {} }));
import { systemFiltersFor } from '../filters';
import { canTakeFromList, isTicketSlaPaused, ticketChannelOf, ticketDeadline, ticketDefaultSort, ticketSupportLine, overdueTicketsFirst, waitingSince, waitingText } from './ticket-list';
import { ticketQueueBuckets } from './ticket-queue-counts';

const now = new Date('2026-11-22T12:00:00Z');
const ticket = (patch: Partial<RecordFull> = {}): RecordFull => ({
  id: 61392, objectTypeKey: 'ticket', title: 'Альфа — запрос пароля', statusKey: 'new',
  createdAt: '2026-11-22T09:30:00Z', takenAt: null, takenBy: null, takenByName: null,
  assignees: [], data: {}, clientWaitingSince: null,
  ...patch,
} as unknown as RecordFull);

describe('строка очереди показывает, сколько ждёт клиент', () => {
  it('считает ожидание с последнего сообщения клиента', () => {
    const row = ticket({ clientWaitingSince: '2026-11-22T10:45:00Z', assignees: [{ id: 7, name: 'Анна', role: 'assignee' }] } as Partial<RecordFull>);
    expect(waitingSince(row, now)).toBe('2026-11-22T10:45:00Z');
    expect(waitingText(row, now)).toBe('1 ч 15 мин');
  });

  it('у ничьего обращения считает с поступления, даже если ушёл автоответ', () => {
    expect(waitingSince(ticket(), now)).toBe('2026-11-22T09:30:00Z');
    expect(waitingText(ticket(), now)).toBe('2 ч 30 мин');
  });

  it('не выдумывает ожидание, когда последнее слово за нами и обращение уже взято', () => {
    const taken = ticket({ assignees: [{ id: 7, name: 'Анна', role: 'assignee' }], takenAt: '2026-11-22T09:40:00Z' } as Partial<RecordFull>);
    expect(waitingSince(taken, now)).toBeNull();
    expect(waitingText(taken, now)).toBe('');
  });

  it('не считает ожидание у перенесённых из Planfix и у закрытых', () => {
    expect(waitingSince(ticket({ data: { _planfixId: 15 } }), now)).toBeNull();
    expect(waitingSince(ticket({ statusKey: 'closed' }), now)).toBeNull();
  });
});

describe('взять обращение можно прямо из строки, но только ничьё и открытое', () => {
  it('предлагает «Взять» у обращения в общей очереди', () => {
    expect(canTakeFromList(ticket(), now)).toBe(true);
  });

  it('участник линии — ещё не исполнитель: обращение остаётся в очереди', () => {
    expect(canTakeFromList(ticket({ assignees: [{ id: 9, name: 'Оператор', role: 'participant' }] } as Partial<RecordFull>), now)).toBe(true);
  });

  it('не предлагает взять назначенное, закрытое, перенесённое и не-обращение', () => {
    expect(canTakeFromList(ticket({ assignees: [{ id: 7, name: 'Анна', role: 'assignee' }] } as Partial<RecordFull>), now)).toBe(false);
    expect(canTakeFromList(ticket({ statusKey: 'resolved' }), now)).toBe(false);
    expect(canTakeFromList(ticket({ data: { _planfixId: 15 } }), now)).toBe(false);
    expect(canTakeFromList(ticket({ objectTypeKey: 'task' }), now)).toBe(false);
  });
});

describe('порядок обращений по умолчанию', () => {
  it('сортирует по ожиданию очередь, мои и ждущие ответа, по сроку — общий список', () => {
    expect(ticketDefaultSort('ticket', { statusState: 'open', unassigned: true })).toEqual({ key: 'waiting', dir: 'asc' });
    expect(ticketDefaultSort('ticket', { statusState: 'open', mine: true })).toEqual({ key: 'waiting', dir: 'asc' });
    expect(ticketDefaultSort('ticket', { statusState: 'open', clientWaiting: true })).toEqual({ key: 'waiting', dir: 'asc' });
    expect(ticketDefaultSort('ticket', { statusState: 'done' })).toBeNull();
    expect(ticketDefaultSort('ticket', {})).toEqual({ key: 'answerBy', dir: 'asc' });
    expect(ticketDefaultSort('task', { statusState: 'open', mine: true })).toBeNull();
  });

  it('сохраняет порядок внутри групп и не поднимает закрытые со старым сроком', () => {
    const past = '2026-11-22T11:59:00Z';
    const rows = [
      ticket({ id: 1 }), ticket({ id: 2, slaDeadlineAt: past }),
      ticket({ id: 3, statusKey: 'closed', slaDeadlineAt: past }), ticket({ id: 4, slaDeadlineAt: past }),
    ];
    expect(overdueTicketsFirst(rows, now).map((row) => row.id)).toEqual([2, 4, 1, 3]);
    expect(rows.map((row) => row.id)).toEqual([1, 2, 3, 4]);
  });

  it('у «Просроченных» сверху самые давние — по сроку ответа, сортирует сервер (AVA-61420)', () => {
    expect(ticketDefaultSort('ticket', { statusState: 'open', slaOverdue: true })).toEqual({ key: 'answerBy', dir: 'asc' });
  });

  it('«Открытые» остаются в порядке сервера: сортировка в браузере догрузила бы 1,4 тыс. перенесённых обращений', () => {
    expect(ticketDefaultSort('ticket', { statusState: 'open' })).toEqual({ key: 'answerBy', dir: 'asc' });
  });
});

describe('числа у пресетов очереди считает сервер по тем же условиям, что и список', () => {
  it('просит у сервера только рабочие пресеты, с командой и «мои» как у списка', () => {
    const buckets = ticketQueueBuckets(systemFiltersFor('ticket'), {
      teamId: 3, ctx: { userId: 7, statuses: [{ key: 'new', active: true }, { key: 'closed', active: false }], now },
    });
    expect(Object.keys(buckets)).toEqual(['queue', 'line-1', 'line-2', 'mine-open', 'waiting', 'sla-overdue', 'open']);
    const mine = JSON.stringify(buckets['mine-open']);
    expect(mine).toContain('"field":"assignee","op":"eq","value":7');
    expect(mine).toContain('"field":"teamId","op":"eq","value":3');
    expect(mine).toContain('"field":"deleteRequestedAt","op":"is_null"');
    expect(JSON.stringify(buckets['line-1'])).toContain('"field":"supportLine","op":"eq","value":"l1"');
    expect(JSON.stringify(buckets['line-2'])).toContain('"field":"supportLine","op":"eq","value":"l2"');
    expect(JSON.stringify(buckets.waiting)).toContain('clientWaiting');
  });
});

describe('канал обращения виден в строке (AVA-61416)', () => {
  it('берёт ключ канала, а у старых обращений — подпись', () => {
    expect(ticketChannelOf({ channelKey: 'telegram', channel: 'Telegram' })).toBe('telegram');
    expect(ticketChannelOf({ channel: 'E-mail' })).toBe('email');
    expect(ticketChannelOf({ channel: 'Телефон' })).toBe('phone');
    expect(ticketChannelOf({ channel: 'Звонок' })).toBe('phone');
    expect(ticketChannelOf({ channelKey: ' WhatsApp ' })).toBe('whatsapp');
  });

  it('определяет линию ТП (по умолчанию 1-я линия)', () => {
    expect(ticketSupportLine(null)).toBe('l1');
    expect(ticketSupportLine({})).toBe('l1');
    expect(ticketSupportLine({ support_line: 'l1' })).toBe('l1');
    expect(ticketSupportLine({ support_line: 'l2' })).toBe('l2');
    expect(ticketSupportLine({ support_line: ' L2 ' })).toBe('l2');
  });

  it('не выдумывает канал, если его нет или он незнаком', () => {
    expect(ticketChannelOf({})).toBeNull();
    expect(ticketChannelOf({ channel: 'Планфикс' })).toBeNull();
    expect(ticketChannelOf(null)).toBeNull();
  });
});

describe('срок ответа показан остатком: жёлтый перед сроком, красный после (AVA-61419)', () => {
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

  it('после срока — «просрочен» на столько-то, крупной единицей', () => {
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(-40) }), now)).toEqual({ text: 'просрочен 40 мин', tone: 'overdue' });
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(-200) }), now)).toEqual({ text: 'просрочен 3 ч', tone: 'overdue' });
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(-(2 * 24 * 60 + 18 * 60)) }), now)).toEqual({ text: 'просрочен 2 дн', tone: 'overdue' });
  });

  it('до срока — «через», а с момента предупреждения сервера — жёлтым', () => {
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(200), slaWarningAt: at(185) } as Partial<RecordFull>), now)).toEqual({ text: 'через 3 ч', tone: 'normal' });
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(10), slaWarningAt: at(-5) } as Partial<RecordFull>), now)).toEqual({ text: 'через 10 мин', tone: 'soon' });
  });

  it('без настроенного предупреждения жёлтым не красит — порог не выдумываем', () => {
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(5), slaWarningAt: null } as Partial<RecordFull>), now)).toEqual({ text: 'через 5 мин', tone: 'normal' });
  });

  it('последняя минута и только что прошедший срок не превращаются в «0 мин»', () => {
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(0.5) }), now)?.text).toBe('через минуту');
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(-0.5) }), now)?.text).toBe('срок истёк');
  });

  it('нет срока или обращение закрыто — остатка нет', () => {
    expect(ticketDeadline(ticket({ slaDeadlineAt: null }), now)).toBeNull();
    expect(ticketDeadline(ticket({ slaDeadlineAt: at(-40), statusKey: 'resolved' }), now)).toBeNull();
    expect(ticketDeadline(ticket({ slaDeadlineAt: 'не дата' }), now)).toBeNull();
    expect(ticketDeadline(ticket({ objectTypeKey: 'task', slaDeadlineAt: at(-40) }), now)).toBeNull();
  });

  it('для обращения на паузе SLA («Ждёт клиента») возвращает «На паузе» и не помечает просрочкой', () => {
    const paused = ticket({ statusKey: 'waiting', slaDeadlineAt: at(-40) });
    expect(isTicketSlaPaused(paused)).toBe(true);
    expect(ticketDeadline(paused, now)).toEqual({ text: 'На паузе', tone: 'paused' });
    expect(canTakeFromList(paused, now)).toBe(false);
    expect(ticketDeadline(ticket({ statusKey: 'waiting', slaDeadlineAt: null }), now)).toEqual({ text: 'На паузе', tone: 'paused' });
  });
});
