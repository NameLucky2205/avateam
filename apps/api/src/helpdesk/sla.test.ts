import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';
import { SLA_KEY, applyTicketDeadline, computeResumedSlaDeadlines, getSlaSettings, resumeTicketDeadline, saveSlaSettings } from './sla.js';

const saveAccountSetting = vi.hoisted(() => vi.fn());
const getRoutingSettings = vi.hoisted(() => vi.fn());

vi.mock('../account-settings-audit.js', () => ({ saveAccountSetting }));
vi.mock('./routing.js', () => ({ getRoutingSettings }));

afterEach(() => {
  vi.clearAllMocks();
});

describe('helpdesk/sla — сохранение и расчёт с каноническими и унаследованными EN-ключами (#770)', () => {
  it('getSlaSettings нормализует сохранённые в EN-локали ключи Priority/Standard/Basic в канонические', async () => {
    const db = {
      query: vi.fn().mockResolvedValue({
        rows: [{
          value: {
            schedule: null,
            levels: {
              Priority: { new: 15, in_progress: 90 },
              Standard: { new: 30 },
              Basic: { new: 60 },
            },
          },
        }],
      }),
    } as unknown as Db;

    const settings = await getSlaSettings(db, 7);
    expect(settings).toEqual({
      schedule: null,
      levels: {
        Приоритетный: { new: 15, in_progress: 90 },
        Стандартный: { new: 30 },
        Базовый: { new: 60 },
      },
    });
  });

  it('saveSlaSettings сохраняет канонические ключи и преобразует EN-алиасы перед записью в БД', async () => {
    const saved = await saveSlaSettings(7, {
      schedule: null,
      levels: {
        Priority: { new: 10 },
        Стандартный: { new: 25 },
        Basic: { in_progress: 180 },
      },
    });
    expect(saved.levels).toEqual({
      Приоритетный: { new: 10 },
      Стандартный: { new: 25 },
      Базовый: { in_progress: 180 },
    });
    expect(saveAccountSetting).toHaveBeenCalledWith(7, SLA_KEY, saved);
  });

  it('applyTicketDeadline применяет лимит уровня Приоритетный даже если в настройке остались EN-ключи', async () => {
    getRoutingSettings.mockResolvedValue({ warningMinutes: 5 });
    const since = new Date('2026-10-14T10:00:00.000Z');
    const query = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM records r JOIN object_types')) {
        return {
          rows: [{
            typeKey: 'ticket',
            statusKey: 'new',
            limit: 60,
            since,
            level: 'Приоритетный',
            pausedAt: null,
          }],
        };
      }
      if (sql.includes('FROM account_settings')) {
        return {
          rows: [{
            value: {
              schedule: null,
              levels: { Priority: { new: 15 } },
            },
          }],
        };
      }
      return { rows: [] };
    });
    const client = { query } as unknown as pg.PoolClient;

    await applyTicketDeadline(client, 7, 42);

    const updateCall = query.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE records SET sla_deadline_at'));
    expect(updateCall).toBeDefined();
    expect(updateCall![1]).toEqual([
      42,
      '2026-10-14T10:15:00.000Z',
      '2026-10-14T10:10:00.000Z',
    ]);
  });
});

describe('computeResumedSlaDeadlines и resumeTicketDeadline — возобновление SLA после паузы (#469)', () => {
  const WORK = { timeZone: 'Europe/Moscow', days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' };

  it('пауза через ночь не задваивает нерабочие часы и сохраняет точный остаток рабочих минут', () => {
    // Пн 16:00 МСК + 240 мин = Вт 11:00 МСК (08:00Z). Пауза Пн 17:00 МСК (14:00Z) → осталось 180 раб. мин.
    // Выход из паузы Вт 10:00 МСК (07:00Z) → новый дедлайн Вт 13:00 МСК (10:00Z), warning за 15 мин = 12:45 МСК (09:45Z).
    const res = computeResumedSlaDeadlines({
      pausedAt: '2026-10-12T14:00:00.000Z',
      resumedAt: '2026-10-13T07:00:00.000Z',
      deadlineAt: '2026-10-13T08:00:00.000Z',
      warningAt: '2026-10-13T07:45:00.000Z',
      schedule: WORK,
      warningMinutes: 15,
    });
    expect(res).toEqual({
      deadlineAt: '2026-10-13T10:00:00.000Z',
      warningAt: '2026-10-13T09:45:00.000Z',
    });
  });

  it('дневная пауза переносит остаток через конец смены на утро следующего рабочего дня, а не в нерабочие часы', () => {
    // Пн 13:00 МСК + 240 мин = Пн 17:00 МСК (14:00Z). Пауза Пн 15:00 МСК (12:00Z) → осталось 120 раб. мин.
    // Выход из паузы Пн 17:00 МСК (14:00Z) → 60 мин Пн (17:00–18:00) + 60 мин Вт (09:00–10:00) = Вт 10:00 МСК (07:00Z).
    const res = computeResumedSlaDeadlines({
      pausedAt: '2026-10-12T12:00:00.000Z',
      resumedAt: '2026-10-12T14:00:00.000Z',
      deadlineAt: '2026-10-12T14:00:00.000Z',
      warningAt: '2026-10-12T13:45:00.000Z',
      schedule: WORK,
      warningMinutes: 15,
    });
    expect(res).toEqual({
      deadlineAt: '2026-10-13T07:00:00.000Z',
      warningAt: '2026-10-13T06:45:00.000Z',
    });
  });

  it('уже просроченное до паузы обращение сохраняет просрочку и не сдвигается в будущее', () => {
    const res = computeResumedSlaDeadlines({
      pausedAt: '2026-10-12T14:30:00.000Z',
      resumedAt: '2026-10-13T07:00:00.000Z',
      deadlineAt: '2026-10-12T14:00:00.000Z',
      warningAt: '2026-10-12T13:45:00.000Z',
      schedule: WORK,
      warningMinutes: 15,
    });
    expect(res).toEqual({
      deadlineAt: '2026-10-12T14:00:00.000Z',
      warningAt: '2026-10-12T13:45:00.000Z',
    });
  });

  it('resumeTicketDeadline читает график SLA и routing.warningMinutes и обновляет запись в транзакции', async () => {
    getRoutingSettings.mockResolvedValue({ warningMinutes: 15 });
    const query = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('FROM account_settings')) {
        return { rows: [{ value: { schedule: WORK, levels: {} } }] };
      }
      return { rows: [] };
    });
    const client = { query } as unknown as pg.PoolClient;

    const next = await resumeTicketDeadline(client, 7, 42, {
      pausedAt: '2026-10-16T14:00:00.000Z', // Пт 17:00 МСК
      resumedAt: '2026-10-19T06:30:00.000Z', // Пн 09:30 МСК
      deadlineAt: '2026-10-19T07:00:00.000Z', // Пн 10:00 МСК (120 раб. мин остатка: 60 Пт + 60 Пн)
      warningAt: '2026-10-19T06:45:00.000Z',
    });

    expect(next).toEqual({
      deadlineAt: '2026-10-19T08:30:00.000Z', // Пн 11:30 МСК
      warningAt: '2026-10-19T08:15:00.000Z', // Пн 11:15 МСК
    });
    const updateCall = query.mock.calls.find(([sql]) => typeof sql === 'string' && sql.includes('UPDATE records SET sla_deadline_at'));
    expect(updateCall?.[1]).toEqual([42, '2026-10-19T08:30:00.000Z', '2026-10-19T08:15:00.000Z']);
  });
});
