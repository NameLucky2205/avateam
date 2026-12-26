import { describe, expect, it } from 'vitest';
import {
  computeSeveritySlaDeadline,
  evaluateSeveritySlaRisk,
  slaRiskBadgeClass,
  slaRiskTooltip,
} from './severity-sla';

describe('GitLab #333 (web): SLA по серьёзности — расчёт, риск и стили бейджа', () => {
  it('считает срок по рабочим дням Пн–Пт (P0 = 1 раб. день, P1 = 5 раб. дней, P2/P3 = null)', () => {
    const fri = new Date('2026-12-11T15:00:00+09:00');
    expect(computeSeveritySlaDeadline('P0', fri, 'Asia/Yakutsk')?.toISOString())
      .toBe(new Date('2026-12-14T15:00:00+09:00').toISOString());

    const sat = new Date('2026-12-12T12:00:00+09:00');
    expect(computeSeveritySlaDeadline('P0', sat, 'Asia/Yakutsk')?.toISOString())
      .toBe(new Date('2026-12-15T00:00:00+09:00').toISOString());

    const mon = new Date('2026-12-07T10:00:00+09:00');
    expect(computeSeveritySlaDeadline('P1', mon, 'Asia/Yakutsk')?.toISOString())
      .toBe(new Date('2026-12-14T10:00:00+09:00').toISOString());

    expect(computeSeveritySlaDeadline('P2', mon)).toBeNull();
    expect(computeSeveritySlaDeadline('P3', mon)).toBeNull();
  });

  it('оценивает все состояния риска и итога закрытия', () => {
    const now = new Date('2026-12-10T12:00:00Z');

    const low = evaluateSeveritySlaRisk({
      severity: 'P0',
      deadlineAt: '2026-12-11T00:00:00Z',
      now,
    });
    expect(low).toMatchObject({ level: 'low', label: 'SLA в норме' });
    expect(slaRiskBadgeClass(low.level)).toContain('tone-success');

    const highP0 = evaluateSeveritySlaRisk({
      severity: 'P0',
      deadlineAt: '2026-12-10T16:00:00Z',
      now,
    });
    expect(highP0).toMatchObject({ level: 'high', label: 'SLA риск' });
    expect(slaRiskBadgeClass(highP0.level)).toContain('tone-warning');

    const highP1 = evaluateSeveritySlaRisk({
      severity: 'P1',
      deadlineAt: '2026-12-11T06:00:00Z',
      now,
    });
    expect(highP1).toMatchObject({ level: 'high', label: 'SLA риск' });

    const breached = evaluateSeveritySlaRisk({
      severity: 'P1',
      deadlineAt: '2026-12-10T09:00:00Z',
      now,
    });
    expect(breached).toMatchObject({ level: 'breached', label: 'SLA нарушен' });
    expect(slaRiskBadgeClass(breached.level)).toContain('status-danger');

    const met = evaluateSeveritySlaRisk({
      severity: 'P0',
      isClosed: true,
      slaOutcome: 'met',
      now,
    });
    expect(met).toEqual({ level: 'met', label: 'SLA: успел', remainingMs: null });
    expect(slaRiskBadgeClass(met.level)).toContain('tone-success');

    const missed = evaluateSeveritySlaRisk({
      severity: 'P0',
      isClosed: true,
      slaOutcome: 'breached',
      now,
    });
    expect(missed).toEqual({ level: 'breached', label: 'SLA: не успел', remainingMs: null });

    expect(evaluateSeveritySlaRisk({ severity: 'P3', deadlineAt: '2026-12-10T09:00:00Z', now }))
      .toEqual({ level: 'none', label: '', remainingMs: null });
  });

  it('формирует читаемую подсказку для бейджа SLA', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    const res = evaluateSeveritySlaRisk({
      severity: 'P0',
      deadlineAt: '2026-12-10T16:00:00Z',
      now,
    });
    const tip = slaRiskTooltip(res, 'P0', '2026-12-10T16:00:00Z');
    expect(tip).toContain('SLA риск (P0)');
    expect(tip).toContain('осталось ~4 ч');
  });
});
