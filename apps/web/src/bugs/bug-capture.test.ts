// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { networkSummary, startScreenRecording } from './bug-capture';

afterEach(() => {
  vi.unstubAllGlobals();
});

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

it('останавливает дорожки потока, если MediaRecorder бросает ошибку при запуске (#705)', async () => {
  const stopTrack = vi.fn();
  const fakeStream = {
    getTracks: () => [{ stop: stopTrack }],
    getVideoTracks: () => [{ addEventListener: vi.fn(), stop: stopTrack }],
  } as unknown as MediaStream;

  vi.stubGlobal('navigator', {
    ...navigator,
    mediaDevices: { getDisplayMedia: vi.fn().mockResolvedValue(fakeStream) },
  });
  class FailingRecorder {
    static isTypeSupported = () => false;
    constructor() {
      throw new Error('codec unsupported');
    }
  }
  vi.stubGlobal('MediaRecorder', FailingRecorder);

  await expect(startScreenRecording()).rejects.toThrow('codec unsupported');
  expect(stopTrack).toHaveBeenCalledTimes(1);
});
