import { describe, expect, it } from 'vitest';
import { conversationOf, normalizeCall, processingFor, responseFor, type CommunicationFact } from './communication-response.js';

const incoming: CommunicationFact = { actionId: 10, recordId: 20, accountId: 1, channel: 'telegram', direction: 'in',
  externalId: 'chat-7', occurredAt: '2026-11-20T10:00:00Z', payload: { botId: 3, via: 'line-1' } };
const reply = (patch: Partial<CommunicationFact> = {}): CommunicationFact => ({ ...incoming, actionId: 11,
  direction: 'out', occurredAt: '2026-11-20T10:01:00Z', authorId: 8, authorName: 'Оператор',
  payload: { botId: 3, via: 'line-1', by: 'user' }, ...patch });

describe('факт ответа в том же диалоге', () => {
  it('успешный ответ сотрудника закрывает ожидание, внутренний комментарий не участвует', () => {
    expect(responseFor(incoming, [reply()])).toMatchObject({ status: 'answered', answeredBy: { id: 8, name: 'Оператор' } });
    expect(responseFor(incoming, [])).toMatchObject({ status: 'unanswered' });
  });
  it.each([
    { recordId: 99 }, { accountId: 2 }, { channel: 'max' as const }, { externalId: 'chat-other' },
    { payload: { botId: 4, via: 'line-1', by: 'user' } }, { payload: { botId: 3, via: 'line-other', by: 'user' } },
    { occurredAt: '2026-11-20T09:59:00Z' },
  ])('чужой диалог или более ранний ответ не скрывает ожидание: %j', (patch) => {
    expect(responseFor(incoming, [reply(patch)])).toMatchObject({ status: 'unanswered' });
  });
  it('письмо в исходящих и ошибка отправки не выдаются за ответ', () => {
    const email: CommunicationFact = { ...incoming, channel: 'email', externalId: '<message@example.ru>',
      payload: { from: { email: 'Client@Example.ru' }, via: '11' } };
    const outgoing = reply({ channel: 'email', externalId: 'client@example.ru', payload: { via: '11' },
      mail: { folder: 'outbox', sentAt: null, sendError: null } });
    expect(responseFor(email, [outgoing]).status).toBe('queued');
    expect(responseFor(email, [{ ...outgoing, mail: { folder: 'outbox', sentAt: null, sendError: 'Ошибка доставки' } }]).status).toBe('failed');
    expect(responseFor(email, [{ ...outgoing, mail: { folder: 'sent', sentAt: outgoing.occurredAt, sendError: null } }]).status).toBe('answered');
  });
  it('новое входящее после ответа снова ждёт ответа', () => {
    expect(responseFor({ ...incoming, actionId: 12, occurredAt: '2026-11-20T10:02:00Z' }, [reply()]).status).toBe('unanswered');
  });
  it('отправка с ошибкой не считается ответом мессенджера', () => {
    expect(responseFor(incoming, [reply({ payload: { botId: 3, via: 'line-1', by: 'user', sent: false } })]).status).toBe('failed');
  });
});

describe('ручная обработка', () => {
  it('маркер покрывает только выбранное и более ранние сообщения, а не новое входящее', () => {
    const marker = { throughActionId: 10, conversation: conversationOf(incoming), state: 'handled' as const,
      occurredAt: '2026-11-20T10:03:00Z' };
    expect(processingFor(incoming, responseFor(incoming, []), [marker])).toBe('handled');
    const newer = { ...incoming, actionId: 12, occurredAt: '2026-11-20T10:02:00Z' };
    expect(processingFor(newer, responseFor(newer, []), [marker])).toBe('needs_reply');
    expect(processingFor({ ...incoming, payload: { botId: 9, via: 'line-1' } }, responseFor(incoming, []), [marker])).toBe('needs_reply');
  });
});

describe('достоверность звонка', () => {
  it.each([
    { extension: '199', employeeId: null },
    { sipUri: 'sip:199@pbx.example.ru', employeeId: null },
  ])('старый добавочный или SIP без подтверждения оператора не закрывает ожидание: %j', (answeredBy) => {
    const legacy = { sessionId: 'legacy-group', outcome: 'answered', answeredBy };
    const call = normalizeCall(legacy);
    expect(call?.answerEvidence).toBe('unknown');
    const source = { ...incoming, channel: 'phone' as const, payload: { call: legacy } };
    const response = responseFor(source, []);
    expect(response.status).toBe('unknown');
    expect(processingFor(source, response, [])).toBe('needs_reply');
  });

  it('явное подтверждение ответа оператора сохраняет положительный результат', () => {
    const source = { ...incoming, channel: 'phone' as const, payload: { call: {
      sessionId: 'confirmed', outcome: 'answered', answerEvidence: 'operator',
      answeredBy: { extension: '101', employeeId: 8, employeeName: 'Оператор' },
    } } };
    const response = responseFor(source, []);
    expect(response.status).toBe('answered');
    expect(processingFor(source, response, [])).toBe('handled');
  });

  it('ответ АТС или голосового меню не закрывает ожидание ответа человека', () => {
    const source = { ...incoming, channel: 'phone' as const, payload: { call: {
      sessionId: 'ivr', outcome: 'answered', outcomeSource: 'call_info', answerEvidence: 'pbx',
    } } };
    const response = responseFor(source, []);
    expect(response.status).toBe('unknown');
    expect(processingFor(source, response, [])).toBe('needs_reply');
  });
  it('старый end-only звонок не объявляется пропущенным или отвеченным', () => {
    const call = { sessionId: 'legacy', requestPin: '101', recordingAvailable: false };
    expect(normalizeCall(call)).toMatchObject({ outcome: 'unknown', durationSeconds: null,
      answeredBy: null, ivrSelectionAvailable: false, ivrSelection: null, route: [] });
    expect(responseFor({ ...incoming, channel: 'phone', payload: { call } }, []).status).toBe('unknown');
  });
  it('сохраняет подтверждённого ответившего и маршрут без выдуманных пунктов IVR', () => {
    expect(normalizeCall({ sessionId: 's', outcome: 'answered', outcomeSource: 'events', answeredBy: { extension: '101' },
      durationSeconds: 30, route: [{ state: 'connected', occurredAt: '2026-11-20T10:00:00Z', targetExtension: '101' }] }))
      .toMatchObject({ outcome: 'answered', answeredBy: { extension: '101', employeeId: null }, ivrSelectionAvailable: false,
        route: [{ state: 'connected', targetExtension: '101' }] });
  });
});

describe('исходящий звонок в журнале (GitLab #297)', () => {
  const call = (direction: 'in' | 'out', outcome: string): CommunicationFact => ({ actionId: 1, recordId: 2, channel: 'phone', direction,
    externalId: 'rostelecom:d:s', occurredAt: '2026-11-23T02:00:00Z', payload: { from: { phone: '79001234556' },
      call: { sessionId: 's', outcome, direction: direction === 'out' ? 'outbound' : 'incoming' } } });

  it('«не дозвонились» ответа не требует: позвонили мы сами', () => {
    const source = call('out', 'not_answered');
    expect(processingFor(source, responseFor(source, []), [])).toBe('handled');
  });
  it('пропущенный входящий по-прежнему требует ответа', () => {
    const source = call('in', 'missed');
    expect(processingFor(source, responseFor(source, []), [])).toBe('needs_reply');
  });
  it('исходящий, возвращённый в очередь вручную, остаётся в ней', () => {
    const source = call('out', 'not_answered');
    const marker = { throughActionId: 1, conversation: conversationOf(source), state: 'needs_reply' as const, occurredAt: '2026-11-23T03:00:00Z' };
    expect(processingFor(source, responseFor(source, []), [marker])).toBe('needs_reply');
  });
});
