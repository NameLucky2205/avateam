// Срез отчёта в прогнозе релиза и «что, если» (волна 1): уходит на сервер только выбранный срез.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const req = vi.hoisted(() => vi.fn());
vi.mock('../http', () => ({ req }));

import { devForecastApi } from './dev-forecast';

beforeEach(() => { req.mockReset().mockResolvedValue({}); });

describe('срез в прогнозе релиза и «что, если»', () => {
  it('прогноз релиза: срез и направление — в адресе; срез «все» адрес не меняет', async () => {
    await devForecastApi.releaseForecast({ boardId: 5, projectId: 2, slice: 'code', discipline: 'backend' });
    const url = new URL(String(req.mock.calls[0]![0]), 'http://x');
    expect(Object.fromEntries(url.searchParams)).toEqual({ slice: 'code', discipline: 'backend', boardId: '5', projectId: '2' });

    await devForecastApi.releaseForecast({ boardId: 5, slice: 'all', discipline: null });
    expect(req.mock.calls[1]![0]).toBe('/api/dev/forecast/release?boardId=5');
  });

  it('«что, если»: срез — в теле запроса; срез «все» тело не меняет', async () => {
    await devForecastApi.whatIf({ additionalTasks: 3, projectId: 2, slice: 'nocode', discipline: 'design' });
    expect(JSON.parse(req.mock.calls[0]![1].body)).toEqual({ additionalTasks: 3, projectId: 2, slice: 'nocode', discipline: 'design' });

    await devForecastApi.whatIf({ additionalTasks: 3, slice: 'all', discipline: null });
    expect(JSON.parse(req.mock.calls[1]![1].body)).toEqual({ additionalTasks: 3 });
  });
});
