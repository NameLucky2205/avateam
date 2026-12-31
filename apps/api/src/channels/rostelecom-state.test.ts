import { describe, expect, it } from 'vitest';
import {
  normalizeRostelecomTimestamp, rostelecomClientPhone, rostelecomEventKey, mergeRostelecomCallMetadata,
  summarizeRostelecomSession, type RostelecomCallEvent,
} from './rostelecom-state.js';

const base: RostelecomCallEvent = {
  domain: 'example.rt.ru', sessionId: 'call-1', type: 'incoming', state: 'new',
  originalTimestamp: '2026-11-20 15:00:00', occurredAt: '2026-11-20T12:00:00.000Z',
  receivedAt: '2026-11-20T12:00:01.000Z', fromNumber: 'sip:+79140000001@example.rt.ru',
  requestNumber: 'sip:101@example.rt.ru', requestPin: '101', recordingAvailable: false,
};
const event = (state: RostelecomCallEvent['state'], seconds: number, patch: Partial<RostelecomCallEvent> = {}): RostelecomCallEvent => ({
  ...base, state, occurredAt: new Date(Date.parse(base.occurredAt) + seconds * 1000).toISOString(), ...patch,
});

describe('время Ростелекома', () => {
  it.each([
    ['2026-11-20 15:34:53.311', '2026-11-20T12:34:53.311Z'],
    ['2026-11-20T12:34:53Z', '2026-11-20T12:34:53.000Z'],
    ['2026-11-20T15:34:53+03:00', '2026-11-20T12:34:53.000Z'],
    ['2026-11-20T21:34:53+09:00', '2026-11-20T12:34:53.000Z'],
  ])('нормализует %s в UTC, не заменяя явную зону', (input, expected) => {
    expect(normalizeRostelecomTimestamp(input)).toBe(expected);
  });
  it.each(['yesterday', '2026-02-30 15:00:00', '2026-11-20 29:00:00', '2026-00-20 12:00:00'])('отклоняет неверную дату %s', (value) => {
    expect(normalizeRostelecomTimestamp(value)).toBeNull();
  });
});

describe('маршрут и результат одной сессии', () => {
  it('старый единственный end не выдаёт за пропущенный звонок', () => {
    const summary = summarizeRostelecomSession([event('end', 60)])!;
    expect(summary.call).toMatchObject({ outcome: 'unknown', outcomeSource: 'unknown', historyComplete: false, durationSeconds: null });
    expect(summary.clientPhone).toBe('79140000001');
  });
  it('новый завершённый звонок без соединения показывает как пропущенный', () => {
    expect(summarizeRostelecomSession([base, event('calling', 2), event('end', 15)])!.call)
      .toMatchObject({ outcome: 'missed', durationSeconds: 15, historyComplete: true });
  });
  it('исходящий без ответа связывает с внешним клиентом', () => {
    const patch = { type: 'outbound' as const, fromNumber: 'sip:101@example.rt.ru', fromPin: '101', requestNumber: '+74950000001', requestPin: undefined };
    const summary = summarizeRostelecomSession([event('new', 0, patch), event('end', 15, patch)])!;
    expect(summary.clientPhone).toBe('74950000001');
    expect(summary.call.outcome).toBe('not_answered');
  });
  it('поздний connected уточняет уже завершённую сессию, поздний calling ответ не отменяет', () => {
    const summary = summarizeRostelecomSession([event('end', 60), event('connected', 10), base, event('calling', 2)])!;
    expect(summary.call).toMatchObject({ outcome: 'answered', outcomeSource: 'events', answeredAt: '2026-11-20T12:00:10.000Z', durationSeconds: 60 });
  });
  it('первого ответившего сохраняет, внутренний перевод добавляет в маршрут', () => {
    const transfer = event('connected', 25, { type: 'internal', fromNumber: 'sip:101@example.rt.ru', requestNumber: 'sip:102@example.rt.ru', fromPin: '101', requestPin: '102' });
    const summary = summarizeRostelecomSession([base, event('connected', 10), transfer, event('end', 60)])!;
    expect(summary.call.answeredBy).toMatchObject({ extension: '101', employeeId: null, employeeName: null });
    expect(summary.call.route).toContainEqual(expect.objectContaining({ type: 'internal', fromExtension: '101', targetExtension: '102' }));
    expect(summary.clientPhone).toBe('79140000001');
    expect(summary.call.fromNumber).toBe(base.fromNumber);
    expect(summary.call.ivrSelectionAvailable).toBe(false);
    expect(summary.call.ivrSelection).toBeNull();
  });
  it('внутреннее плечо не закрывает внешний звонок и не создаёт внешнего клиента', () => {
    expect(summarizeRostelecomSession([event('connected', 2, { type: 'internal' })])).toBeNull();
    expect(summarizeRostelecomSession([base, event('end', 10, { type: 'internal' })])!.ended).toBe(false);
    expect(summarizeRostelecomSession([event('end', 10, { fromNumber: '101' })])!.clientPhone).toBeNull();
  });
  it('внутреннее соединение само по себе не доказывает ответ внешнему клиенту', () => {
    expect(summarizeRostelecomSession([base, event('connected', 2, { type: 'internal' }), event('end', 10)])!.call.outcome).toBe('unknown');
  });
  it('повтор доставки не раздувает маршрут, одновременный другой участник остаётся', () => {
    const connected = event('connected', 10);
    const another = event('connected', 10, { requestPin: '102', requestNumber: 'sip:102@example.rt.ru' });
    const summary = summarizeRostelecomSession([base, connected, { ...connected, receivedAt: '2026-11-20T12:01:00.000Z' }, another, event('end', 60)])!;
    expect(summary.call.route).toHaveLength(4);
    expect(rostelecomEventKey(connected)).toBe(rostelecomEventKey({ ...connected, receivedAt: '2026-11-20T13:00:00.000Z' }));
    expect(rostelecomEventKey(connected)).not.toBe(rostelecomEventKey(another));
  });
  it('запись разговора не исчезает из-за последующей доставки false', () => {
    expect(summarizeRostelecomSession([event('connected', 10, { recordingAvailable: true }), event('end', 60)])!.call.recordingAvailable).toBe(true);
  });
  it('не объединяет разные аккаунтные домены и сессии', () => {
    expect(() => summarizeRostelecomSession([base, { ...base, domain: 'other.rt.ru' }])).toThrow('разных сессий');
    expect(() => summarizeRostelecomSession([base, { ...base, sessionId: 'another' }])).toThrow('разных сессий');
    expect(summarizeRostelecomSession([])).toBeNull();
  });
});

describe('внешний номер из адреса SIP', () => {
  it.each(['101', 'sip:101@79140000001.example.rt.ru', 'sip:admin@79140000001.example.rt.ru'])('не подменяет клиента добавочным %s', (value) => {
    expect(rostelecomClientPhone(value)).toBeNull();
  });
  it('нормализует телефон, не используя цифры домена', () => {
    expect(rostelecomClientPhone('sip:+7 (914) 000-00-01@192.168.0.1')).toBe('79140000001');
  });
});

describe('соединение с АТС и ответ сотрудника — разные факты', () => {
  it('соединение с голосовым меню без PIN не выдаёт за ответ сотрудника', () => {
    const summary = summarizeRostelecomSession([
      event('new', 0, { requestPin: undefined, requestNumber: 'sip:MainMenuIVR@pbx.example.com' }),
      event('connected', 2, { requestPin: undefined, requestNumber: 'sip:MainMenuIVR@pbx.example.com' }),
      event('end', 16, { requestPin: undefined, requestNumber: 'sip:MainMenuIVR@pbx.example.com' }),
    ])!;
    expect(summary.call).toMatchObject({ outcome: 'answered', answerEvidence: 'pbx', answeredBy: { extension: null, employeeId: null } });
  });
  it('PIN только после проверки справочником подтверждает человеческий ответ', () => {
    expect(summarizeRostelecomSession([base, event('connected', 2), event('end', 16)], new Set(['101']))!.call)
      .toMatchObject({ outcome: 'answered', answerEvidence: 'operator', answeredBy: { extension: '101' } });
  });
});


describe('сохранение подтверждённых данных при поздних событиях', () => {
  it('сырой PIN без справочника остаётся ответом АТС', () => {
    expect(summarizeRostelecomSession([base, event('connected', 2), event('end', 16)])!.call.answerEvidence).toBe('pbx');
  });
  it('справочник отличает фактического оператора от предыдущей группы', () => {
    const summary = summarizeRostelecomSession([
      base, event('connected', 1, { requestPin: 'group-1' }), event('connected', 3, { requestPin: '102' }), event('end', 10),
    ], new Set(['102']))!;
    expect(summary.call.answerEvidence).toBe('operator');
    expect(summary.call.answeredBy?.extension).toBe('102');
    expect(summary.call.answeredAt).toBe('2026-11-20T12:00:03.000Z');
  });
});


describe('обогащение call_info не теряется при повторной доставке', () => {
  it('поздний вебхук сохраняет имена участников уже известных этапов', () => {
    const raw = summarizeRostelecomSession([base, event('connected', 3), event('end', 16)])!.call;
    const verified = { ...raw, route: raw.route!.map((step) => ({ ...step, fromName: 'Клиент', targetName: 'Иван' })) };
    const merged = mergeRostelecomCallMetadata(verified, raw);
    expect(merged.route).toHaveLength(3);
    expect(merged.route).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'connected', fromName: 'Клиент', targetName: 'Иван' })]));
  });
  it('поздний неполный вебхук сохраняет подтверждённого оператора и длительность API', () => {
    const raw = summarizeRostelecomSession([base, event('connected', 3), event('end', 16)])!.call;
    const verified = { ...raw, outcomeSource: 'call_info' as const, answerEvidence: 'operator' as const,
      durationSeconds: 16, recordingAvailable: true, requestedNumber: '+74950000002',
      answeredBy: { ...raw.answeredBy!, employeeId: 15, employeeName: 'Оператор', displayName: 'Оператор' } };
    const late = { ...raw, outcome: 'unknown' as const, answerEvidence: 'unknown' as const,
      outcomeSource: 'unknown' as const, durationSeconds: null, recordingAvailable: false };
    expect(mergeRostelecomCallMetadata(verified, late)).toMatchObject({
      outcome: 'answered', outcomeSource: 'call_info', answerEvidence: 'operator', durationSeconds: 16,
      requestedNumber: '+74950000002', recordingAvailable: true, answeredBy: { employeeId: 15, employeeName: 'Оператор' },
    });
  });
  it('API-результат имеет приоритет над соединением только с АТС', () => {
    const pbx = summarizeRostelecomSession([base, event('connected', 3), event('end', 16)])!.call;
    const result = mergeRostelecomCallMetadata(pbx, { ...pbx, outcome: 'missed', outcomeSource: 'call_info', answerEvidence: 'unknown', answeredBy: null });
    expect(result).toMatchObject({ outcome: 'missed', outcomeSource: 'call_info', answerEvidence: 'unknown' });
  });
  it('маршруты объединяются без повторов и не смешивают разные сессии', () => {
    const original = summarizeRostelecomSession([base, event('end', 16)])!.call;
    const updated = summarizeRostelecomSession([base, event('connected', 3), event('end', 16)])!.call;
    expect(mergeRostelecomCallMetadata(original, updated).route).toHaveLength(3);
    expect(mergeRostelecomCallMetadata({ ...original, sessionId: 'other' }, updated)).toEqual(updated);
    expect(mergeRostelecomCallMetadata({ ...original, domain: 'other.rt.ru' }, updated)).toEqual(updated);
    expect(mergeRostelecomCallMetadata(null, updated)).toEqual(updated);
  });
});

describe('первый подтверждённый ответ сохраняется при переводе', () => {
  it('позднейший оператор остаётся в маршруте, но не заменяет первого ответившего', () => {
    const first = summarizeRostelecomSession([base, event('connected', 2), event('end', 16)], new Set(['101']))!.call;
    const second = { ...first, answeredAt: '2026-11-20T12:00:10.000Z', answeredBy: { ...first.answeredBy!, extension: '102', sipUri: 'sip:102@example.rt.ru' } };
    expect(mergeRostelecomCallMetadata(first, second).answeredBy?.extension).toBe('101');
  });
  it('позднее неизвестное состояние не стирает источник доказанного ответа', () => {
    const first = summarizeRostelecomSession([base, event('connected', 2), event('end', 16)], new Set(['101']))!.call;
    const later = { ...first, outcome: 'unknown' as const, outcomeSource: 'unknown' as const, answerEvidence: 'unknown' as const, answeredBy: null };
    expect(mergeRostelecomCallMetadata(first, later)).toMatchObject({ outcome: 'answered', outcomeSource: 'events', answerEvidence: 'operator' });
  });
  it('поздний вебхук с recordingAvailable=true не воскрешает удалённую по сроку запись (#718)', () => {
    const raw = summarizeRostelecomSession([base, event('connected', 2), event('end', 16)], new Set(['101']))!.call;
    const expiredPrevious = {
      ...raw,
      recordingAvailable: false,
      recording: { status: 'expired' },
    } as typeof raw & { recording: { status: string } };
    const lateIncoming = { ...raw, recordingAvailable: true };
    const merged = mergeRostelecomCallMetadata(expiredPrevious, lateIncoming) as typeof raw & { recording?: { status: string } };
    expect(merged.recordingAvailable).toBe(false);
    expect(merged.recording).toEqual({ status: 'expired' });
  });
});
