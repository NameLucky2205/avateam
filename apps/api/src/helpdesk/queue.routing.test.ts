import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { routeNewTicket } from './queue.js';
import { routingSettingsSchema } from './routing-rules.js';

const { distribution, loads, notify, notifyMany, routing } = vi.hoisted(() => ({
  distribution: vi.fn(), loads: vi.fn(), notify: vi.fn(), notifyMany: vi.fn(), routing: vi.fn(),
}));
vi.mock('./settings.js', () => ({ getDistribution: distribution }));
vi.mock('./operators.js', () => ({ lineOperators: async () => [2, 3], operatorLoads: loads }));
vi.mock('./routing.js', () => ({ getRoutingSettings: routing }));
vi.mock('../notifications.js', () => ({ notify, notifyMany }));
vi.mock('../db.js', () => ({}));
vi.mock('../records.js', () => ({}));
vi.mock('../metamodel.js', () => ({}));

const ticket = { recordId: 10, title: 'Проблема на линии', typeId: 20 };
const defaultQuery = async (sql: string): Promise<{ rows: unknown[]; rowCount?: number }> => {
  if (sql.includes('SELECT timezone')) return { rows: [{ timezone: 'Asia/Yakutsk' }] };
  if (sql.includes('first_in.payload')) return { rows: [{ channel: 'email', title: ticket.title, text: '', via: '7' }] };
  return { rows: [], rowCount: 0 };
};
const query = vi.fn(defaultQuery);
const db = { query } as unknown as pg.PoolClient;

beforeEach(() => {
  vi.clearAllMocks();
  query.mockImplementation(defaultQuery);
  vi.useFakeTimers({ toFake: ['Date'] });
  distribution.mockResolvedValue({ mode: 'auto' });
  routing.mockResolvedValue(routingSettingsSchema.parse({
    rules: [{ id: 'box', name: 'Почта', channel: 'email', mailboxId: 7, operatorIds: [2] }],
    operatorSkills: [{ userId: 2, skills: [], shift: { days: [1], from: '09:00', to: '18:00' } }],
  }));
  loads.mockResolvedValue([{ userId: 2, open: 0, today: 0, lastAssignedAt: null }]);
});
afterEach(() => { vi.useRealTimers(); });

describe('обращение из ящика поддержки', () => {
  it('в режиме очереди применяет правила маршрутизации: сужает уведомления и не автоназначает', async () => {
    distribution.mockResolvedValue({ mode: 'queue' });
    expect(await routeNewTicket(db, 1, ticket)).toBeNull();
    expect(routing).toHaveBeenCalledWith(db, 1);
    expect(loads).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(notifyMany).toHaveBeenCalledWith(1, [2], 'ticket_new', expect.any(String), 10, db);
  });

  it('в режиме очереди сохраняет helpdesk_responsible_id из совпавшего правила', async () => {
    distribution.mockResolvedValue({ mode: 'queue' });
    routing.mockResolvedValue(routingSettingsSchema.parse({
      rules: [{ id: 'box', name: 'Почта', channel: 'email', mailboxId: 7, operatorIds: [2], responsibleId: 9 }],
      operatorSkills: [],
    }));
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('first_in.payload')) return { rows: [{ channel: 'email', title: ticket.title, text: '', via: '7' }] };
      if (sql.includes('UPDATE records SET helpdesk_responsible_id')) return { rows: [], rowCount: 1 };
      if (sql.includes('FROM users WHERE id')) return { rows: [{ name: 'Ответственный' }] };
      return { rows: [], rowCount: 0 };
    });
    expect(await routeNewTicket(db, 1, ticket)).toBeNull();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE records SET helpdesk_responsible_id=$1'),
      [9, 10, 1],
    );
    expect(notifyMany).toHaveBeenCalledWith(1, [2], 'ticket_new', expect.any(String), 10, db);
  });

  it('в режиме очереди откатывается ко всем операторам линии, если кандидатов правила нет', async () => {
    distribution.mockResolvedValue({ mode: 'queue' });
    routing.mockResolvedValue(routingSettingsSchema.parse({
      rules: [{ id: 'box', name: 'Почта', channel: 'email', mailboxId: 7, skill: 'несуществующий' }],
      operatorSkills: [],
    }));
    expect(await routeNewTicket(db, 1, ticket)).toBeNull();
    expect(notifyMany).toHaveBeenCalledWith(1, [2, 3], 'ticket_new', expect.any(String), 10, db);
  });

  it('на смене учитывает оператора только из правила выбранного ящика', async () => {
    vi.setSystemTime(new Date('2026-12-14T01:00Z'));
    expect(await routeNewTicket(db, 1, ticket)).toBe(2);
    expect(loads).toHaveBeenCalledWith(db, 1, [2], 20, 'Asia/Yakutsk');
    expect(notify).toHaveBeenCalledWith(1, 2, 'assigned', expect.any(String), 10, db);
    expect(notifyMany).not.toHaveBeenCalled();
  });

  it('после смены не обходит правило и оставляет обращение в общей очереди', async () => {
    vi.setSystemTime(new Date('2026-12-14T09:00Z'));
    expect(await routeNewTicket(db, 1, ticket)).toBeNull();
    expect(loads).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(notifyMany).toHaveBeenCalledWith(1, [2, 3], 'ticket_new', expect.any(String), 10, db);
  });
});
