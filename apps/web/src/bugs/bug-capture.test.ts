// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { networkSummary } from './bug-capture';

it('техническая сводка не содержит идентификаторов, параметров и запросов на другие серверы', () => {
  const request = (name: string, startTime = 500) => ({
    name, entryType: 'resource', startTime, duration: 12.25, responseStatus: 200, initiatorType: 'fetch',
  }) as PerformanceResourceTiming;
  const local = location.origin + '/api/';
  expect(networkSummary([
    request('https://outside.invalid/api/search'),
    request(local + 'mail', 1),
    request(local + 'records/99?token=private'),
    request(local + 'unknown_secret'),
  ], 120_200)).toEqual([
    { area: 'records', status: 200, duration: 12 },
    { area: 'other', status: 200, duration: 12 },
  ]);
  expect(networkSummary(Array(42).fill(request(local + 'dev')), 1000)).toHaveLength(30);
});
