import { describe, expect, it } from 'vitest';
import {
  createDevIncidentSchema,
  devIncidentStatusLabel,
  formatMttrMinutes,
  incidentDurationMinutes,
  summarizeDevIncidents,
} from './dev-incidents.js';

describe('dev-incidents shared (#448)', () => {
  it('считает длительность починки и сводку MTTR только по закрытым сбоям', () => {
    expect(incidentDurationMinutes('2026-12-15T10:00:00Z', '2026-12-15T10:45:00Z')).toBe(45);
    expect(incidentDurationMinutes('2026-12-15T10:00:00Z', null)).toBeNull();
    expect(incidentDurationMinutes('2026-12-15T10:00:00Z', '2026-12-15T09:00:00Z')).toBeNull();

    const summary = summarizeDevIncidents([
      { status: 'resolved', startedAt: '2026-12-15T10:00:00Z', resolvedAt: '2026-12-15T10:30:00Z' },
      { status: 'resolved', startedAt: '2026-12-15T11:00:00Z', resolvedAt: '2026-12-15T12:30:00Z' },
      { status: 'resolved', startedAt: '2026-12-15T13:00:00Z', resolvedAt: '2026-12-15T13:10:00Z' },
      // Открытый сбой не должен влиять на MTTR даже если в данных есть resolvedAt.
      { status: 'open', startedAt: '2026-12-15T14:00:00Z', resolvedAt: '2026-12-15T14:05:00Z' },
    ]);
    expect(summary).toEqual({
      total: 4,
      open: 1,
      mitigated: 0,
      resolved: 3,
      avgMttrMinutes: 43,
      medianMttrMinutes: 30,
    });
  });

  it('форматирует MTTR и статусы', () => {
    expect(formatMttrMinutes(null)).toBe('—');
    expect(formatMttrMinutes(0)).toBe('0 мин');
    expect(formatMttrMinutes(45)).toBe('45 мин');
    expect(formatMttrMinutes(135)).toBe('2 ч 15 мин');
    expect(formatMttrMinutes(1560)).toBe('1 д 2 ч');
    expect(devIncidentStatusLabel('open')).toBe('Идёт сбой');
    expect(devIncidentStatusLabel('resolved')).toBe('Починен');
  });

  it('отклоняет небезопасные ID, boolean и некорректные даты', () => {
    const parsed = createDevIncidentSchema.parse({
      projectId: '62459',
      title: 'Не открывается список счетов',
      severity: 'P0',
      affected: 'Все клиенты веб-портала',
      startedAt: '2026-12-15T10:00:00Z',
    });
    expect(parsed.projectId).toBe(62459);
    expect(parsed.status).toBe('open');

    expect(() => createDevIncidentSchema.parse({ projectId: 1, title: '   ' })).toThrow();
    expect(() => createDevIncidentSchema.parse({ projectId: true, title: 'Сбой' })).toThrow();
    expect(() => createDevIncidentSchema.parse({ projectId: 1e20, title: 'Сбой' })).toThrow();
    expect(() => createDevIncidentSchema.parse({ projectId: 1, title: 'Сбой', startedAt: '1' })).toThrow();
    expect(() => createDevIncidentSchema.parse({ projectId: 1, title: 'Сбой', startedAt: '-271821-04-20T00:00:00Z' })).toThrow();
  });
});
