import { describe, expect, it } from 'vitest';
import { zonedDateStart } from '@avateam/shared';
import { projectExternalEvents } from './external-projection.js';
import type { ProviderEvent } from './provider.js';

const event: ProviderEvent = { id: -1, title: 'Встреча', startAt: '2030-03-10T00:00:00Z',
  endAt: '2030-03-11T00:00:00Z', allDay: true, location: null, externalId: 'abc' };
const account = { id: 7, color: '#123456' };

describe('проекция снимка внешнего календаря', () => {
  it.each(['America/Los_Angeles', 'Asia/Yakutsk'])('применяет текущий пояс к дате, включая DST: %s', (timeZone) => {
    const from = zonedDateStart(timeZone, 2030, 3, 10);
    const to = zonedDateStart(timeZone, 2030, 3, 11);
    const result = projectExternalEvents([event], account, from, to, timeZone, { scopedIds: true });
    expect(result).toEqual([expect.objectContaining({ id: 'ext:7:-1', startAt: from.toISOString(), endAt: to.toISOString(), color: '#123456' })]);
  });

  it('отсекает запас окна и не объединяет одинаковые provider ID разных подключений', () => {
    const from = new Date('2030-03-10T00:00:00Z');
    const to = new Date('2030-03-11T00:00:00Z');
    const input = [event, { ...event, id: -2, startAt: to.toISOString(), endAt: null }];
    const first = projectExternalEvents(input, account, from, to, 'UTC', { scopedIds: true });
    const second = projectExternalEvents(input, { ...account, id: 8 }, from, to, 'UTC', { scopedIds: true });
    expect(first).toHaveLength(1);
    expect(first[0]!.id).not.toBe(second[0]!.id);
    expect(projectExternalEvents([event], account, from, to, 'UTC')[0]!.id).toBe('ext:-1');
  });

  it('не меняет точное время и показывает продолжение встречи', () => {
    const timed = { ...event, allDay: false, startAt: '2030-03-09T23:00:00Z', endAt: '2030-03-10T01:00:00Z' };
    expect(projectExternalEvents([timed], account, new Date('2030-03-10T00:00:00Z'), new Date('2030-03-11T00:00:00Z'), 'Asia/Yakutsk'))
      .toEqual([expect.objectContaining({ startAt: timed.startAt, endAt: timed.endAt })]);
  });

  it('пропускает несуществующую местную дату, сохраняя остальные события', () => {
    const invalid = { ...event, startAt: '2011-12-30T00:00:00Z', endAt: null };
    const valid = { ...invalid, id: -2, startAt: '2011-12-31T00:00:00Z' };
    const invalidIds: number[] = [];
    const result = projectExternalEvents([invalid, valid], account, new Date('2011-12-29T00:00:00Z'), new Date('2012-01-02T00:00:00Z'), 'Pacific/Apia', {
      onInvalidDate: id => invalidIds.push(id),
    });
    expect(result.map(item => item.id)).toEqual(['ext:-2']);
    expect(invalidIds).toEqual([-1]);
  });
});
