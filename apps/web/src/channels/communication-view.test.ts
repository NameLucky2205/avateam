import { describe, expect, it } from 'vitest';
import type { CommunicationQueueEntry } from '@avateam/shared';
import {
  communicationClientName, communicationPeriodRange, communicationRecordCaption, communicationResult,
  communicationSummary, formatCommunicationAddress, groupCommunicationsByDay, visibleCommunicationResult,
} from './communication-view';

const entry = (evidence: 'operator' | 'pbx' | 'unknown') => ({
  channel: 'phone', call: { outcome: 'answered', answerEvidence: evidence },
  response: { status: evidence === 'operator' ? 'answered' : 'unknown' },
}) as CommunicationQueueEntry;

const email = (patch: Partial<CommunicationQueueEntry> = {}): CommunicationQueueEntry => ({
  actionId: 1, recordId: 60643, recordTitle: 'promo@mail.example.com', recordTypeKey: 'contact',
  channel: 'email', direction: 'in', text: 'Предлагаю   добавить\nсайт в каталог',
  occurredAt: '2026-11-20T17:50:00Z', receivedAt: '2026-11-20T17:50:00Z',
  contact: null, companyTitle: null, bot: null, via: null, recipient: 'promo@mail.example.com',
  response: { status: 'unanswered', answeredAt: null, answeredBy: null, answerActionId: null },
  processing: { status: 'needs_reply', assignees: [], handledBy: null, handledAt: null, note: null },
  ticketStatus: null, call: null, permissions: { canTake: true, canHandle: true, canReply: true },
  ...patch,
});
const call = (patch: Partial<NonNullable<CommunicationQueueEntry['call']>> = {}): CommunicationQueueEntry => email({
  channel: 'phone', recordTypeKey: 'ticket', recordId: 61403, recordTitle: 'Входящий звонок 79000000049',
  text: 'Входящий звонок 79000000049 завершён.', recipient: '79000000049',
  call: {
    sessionId: 's', outcome: 'answered', outcomeSource: 'events', answerEvidence: 'pbx', durationSeconds: 62,
    requestedNumber: null, answeredBy: null, ivrSelection: null, ivrSelectionAvailable: false, historyComplete: true, route: [],
    ...patch,
  },
});

describe('журнал отличает соединение с АТС от ответа сотрудника', () => {
  it('не выдаёт ответ голосового меню за ответ сотрудника', () => {
    expect(communicationResult(entry('pbx')).label).toBe('Соединён с АТС');
  });
  it('подтверждает ответ только при свидетельстве соединения с оператором', () => {
    expect(communicationResult(entry('operator')).label).toBe('Ответил сотрудник');
  });
  it('сохраняет неизвестность ответившего при техническом соединении', () => {
    expect(communicationResult(entry('unknown')).label).toBe('Соединение установлено');
  });
});

describe('строка журнала не повторяет одно и то же несколько раз', () => {
  it('показывает российский номер в читаемом виде, а адрес почты — как есть', () => {
    expect(formatCommunicationAddress('79000000049')).toBe('+7 900 000-00-49');
    expect(formatCommunicationAddress('8 (900) 000-00-49')).toBe('+7 900 000-00-49');
    expect(formatCommunicationAddress('+74951234567')).toBe('+7 495 123-45-67');
    expect(formatCommunicationAddress('promo@mail.example.com')).toBe('promo@mail.example.com');
    expect(formatCommunicationAddress('703')).toBe('703');
  });

  it('называет клиента контактом, иначе адресом, иначе честно говорит, что он не определён', () => {
    expect(communicationClientName(email({ contact: { id: 1, title: 'Дмитрий Орлов' } }))).toBe('Дмитрий Орлов');
    expect(communicationClientName(call())).toBe('+7 900 000-00-49');
    expect(communicationClientName(email({ recipient: null }))).toBe('Клиент не определён');
  });

  it('вместо служебного текста телефонии пишет, что это был за звонок и сколько он длился', () => {
    expect(communicationSummary(call())).toBe('Входящий звонок · 1 мин 2 с');
    expect(communicationSummary(call({ durationSeconds: null }))).toBe('Входящий звонок');
    expect(communicationSummary({ ...call(), direction: 'out' })).toBe('Исходящий звонок · 1 мин 2 с');
  });

  it('сжимает пробелы и переносы в тексте сообщения и не оставляет строку пустой', () => {
    expect(communicationSummary(email())).toBe('Предлагаю добавить сайт в каталог');
    expect(communicationSummary(email({ text: '  \n ' }))).toBe('Сообщение без текста');
  });

  it('прячет название карточки, если оно повторяет имя клиента или номер телефона', () => {
    expect(communicationRecordCaption(email())).toBeNull();
    expect(communicationRecordCaption(email({ contact: { id: 1, title: 'Дмитрий Орлов' }, recordTitle: 'дмитрий орлов' }))).toBeNull();
    expect(communicationRecordCaption(call())).toBeNull();
    expect(communicationRecordCaption(email({ recordTitle: 'Альфа — запрос пароля к дистрибутиву' }))).toBe('Альфа — запрос пароля к дистрибутиву');
  });

  it('не дублирует «Нет ответа» у сообщения, которое и так стоит в очереди на ответ', () => {
    expect(visibleCommunicationResult(email())).toBeNull();
    expect(visibleCommunicationResult(email({ processing: { ...email().processing, status: 'in_progress' } }))?.label).toBe('Нет ответа');
    expect(visibleCommunicationResult(email({ response: { ...email().response, status: 'failed' } }))?.label).toBe('Ответ не отправлен');
    expect(visibleCommunicationResult(call({ outcome: 'missed' }))?.label).toBe('Пропущен');
  });
});

describe('журнал делится на дни по местному времени', () => {
  const now = new Date(2026, 10, 22, 2, 32);
  const at = (day: number, hour: number) => email({ actionId: day * 100 + hour, occurredAt: new Date(2026, 10, day, hour, 5).toISOString() });

  it('подписывает сегодня, вчера и более ранние дни с днём недели, сохраняя порядок строк', () => {
    const groups = groupCommunicationsByDay([at(22, 1), at(21, 23), at(21, 9), at(20, 21), at(19, 18)], now);
    expect(groups.map((group) => group.label)).toEqual(['Сегодня', 'Вчера', 'Пятница, 20 ноября', 'Четверг, 19 ноября']);
    expect(groups[1]!.entries.map((item) => item.actionId)).toEqual([2123, 2109]);
  });

  it('добавляет год для прошлых лет и собирает в отдельную группу строки с неизвестной датой', () => {
    const old = email({ occurredAt: new Date(2025, 11, 31, 12).toISOString() });
    const broken = email({ occurredAt: 'не дата' });
    expect(groupCommunicationsByDay([old, broken], now).map((group) => group.label)).toEqual(['Среда, 31 декабря 2025', 'Дата неизвестна']);
  });
});

describe('период журнала задаётся одной кнопкой, а не двумя пустыми датами', () => {
  const now = new Date(2026, 10, 22, 2, 32);
  it('считает сегодня, неделю и месяц включительно от текущего дня', () => {
    expect(communicationPeriodRange('all', now)).toEqual({ from: '', to: '' });
    expect(communicationPeriodRange('today', now)).toEqual({ from: '2026-11-22', to: '2026-11-22' });
    expect(communicationPeriodRange('week', now)).toEqual({ from: '2026-11-16', to: '2026-11-22' });
    expect(communicationPeriodRange('month', now)).toEqual({ from: '2026-10-24', to: '2026-11-22' });
  });
});

describe('строка журнала: кто говорил и есть ли запись', () => {
  const call = (over: Record<string, unknown> = {}) => ({ channel: 'phone', direction: 'in', response: { answeredBy: null },
    call: { answeredBy: { extension: '21', displayName: 'Сергей Смирнов', employeeName: null }, recording: 'stored', ...over } }) as never;

  it('имя из справочника АТС вместо добавочного', async () => {
    const { communicationAnsweredBy } = await import('./communication-view');
    expect(communicationAnsweredBy(call())).toBe('принял Сергей Смирнов');
    expect(communicationAnsweredBy({ ...(call() as object), direction: 'out' } as never)).toBe('звонил Сергей Смирнов');
    expect(communicationAnsweredBy(call({ answeredBy: { extension: '21', displayName: null, employeeName: null } }))).toBe('доб. 21');
    expect(communicationAnsweredBy(call({ answeredBy: null }))).toBe('');
  });
  it('подтверждённый сотрудник Team ERP и начавший звонок из карточки важнее справочника', async () => {
    const { communicationAnsweredBy } = await import('./communication-view');
    expect(communicationAnsweredBy({ ...(call() as object), response: { answeredBy: { id: 5, name: 'Анна' } } } as never)).toBe('ответил Анна');
    expect(communicationAnsweredBy({ ...(call({ initiatedBy: { id: 7, name: 'Пётр' } }) as object), direction: 'out' } as never)).toBe('звонил Пётр');
  });
  it('отметка «есть запись» — только у звонка с сохранённой записью', async () => {
    const { communicationHasRecording } = await import('./communication-view');
    expect(communicationHasRecording(call())).toBe(true);
    expect(communicationHasRecording(call({ recording: 'pending' }))).toBe(false);
    expect(communicationHasRecording({ ...(call() as object), channel: 'email' } as never)).toBe(false);
  });
});
