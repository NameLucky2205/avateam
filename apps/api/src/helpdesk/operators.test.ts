// Чистые unit-тесты GitLab #566 (без PG): подсчёт нагрузки операторов для
// автораспределения учитывает сегодняшние переназначения и взятые обращения
// Planfix (через record_actions), исключая бэкфилл-записи и закрытые Planfix.
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';
import { pickOperator } from './distribution.js';
import { OPERATOR_LOADS_SQL, operatorLoads } from './operators.js';

describe('operatorLoads и автораспределение (GitLab #566)', () => {
  it('возвращает пустой список без запроса в БД при пустом наборе операторов', async () => {
    const query = vi.fn();
    const db = { query } as unknown as Db;
    expect(await operatorLoads(db, 1, [], 20, 'Europe/Moscow')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('SQL учитывает время назначения из record_actions (включая переназначения и Planfix), исключая backfill/migration', () => {
    expect(OPERATOR_LOADS_SQL).toContain('FROM record_actions a');
    expect(OPERATOR_LOADS_SQL).toContain("a.type = 'system'");
    expect(OPERATOR_LOADS_SQL).toContain("a.payload->>'kind' = 'assignee'");
    expect(OPERATOR_LOADS_SQL).toContain("a.payload->>'action' = 'added'");
    expect(OPERATOR_LOADS_SQL).toContain("a.payload->>'role' = 'assignee'");
    expect(OPERATOR_LOADS_SQL).toContain("a.payload->>'userId' = x.user_id::text");
    // Не путаем миграции/импорт с реальными сегодняшними назначениями
    expect(OPERATOR_LOADS_SQL).toContain("a.payload ? 'backfill'");
    expect(OPERATOR_LOADS_SQL).toContain("a.payload ? 'migration'");
    expect(OPERATOR_LOADS_SQL).toContain("COALESCE(a.payload->>'source', '') = 'planfix'");
    // При отсутствии записи в ленте чужой taken_at не приписывается другому оператору
    expect(OPERATOR_LOADS_SQL).toContain('WHEN r.taken_by IS NULL OR r.taken_by = x.user_id');
    // «Открыто» — по RECORD_OPEN_SQL (дубли и закрытые обращения Planfix не считаются открытыми)
    expect(OPERATOR_LOADS_SQL).toContain("dl.from_id = r.id AND dl.kind = 'duplicate'");
    expect(OPERATOR_LOADS_SQL).toContain("r.data->'_planfixStatus'->'isActive' IS DISTINCT FROM 'false'::jsonb");
    expect(OPERATOR_LOADS_SQL).toContain('r.deleted_at IS NULL AND r.delete_requested_at IS NULL');
  });

  it('маппит результат запроса и корректно участвует в выборе оператора через pickOperator', async () => {
    const query = vi.fn(async () => ({
      rows: [
        // Оператор A: 0 обращений сегодня (вчерашнее передали B)
        { userId: '10', today: 0, open: 0, lastAssignedAt: new Date('2026-12-29T10:00:00Z') },
        // Оператор B: получил переданное обращение сегодня и уже закрыл его (today = 1, open = 0)
        { userId: '20', today: 1, open: 0, lastAssignedAt: new Date('2026-12-30T08:15:00Z') },
      ],
    }));
    const db = { query } as unknown as Db;

    const loads = await operatorLoads(db, 1, [10, 20], 42, 'Asia/Yakutsk');
    expect(query).toHaveBeenCalledWith(OPERATOR_LOADS_SQL, [1, [10, 20], 42, 'Asia/Yakutsk']);
    expect(loads).toEqual([
      { userId: 10, today: 0, open: 0, lastAssignedAt: '2026-12-29T10:00:00.000Z' },
      { userId: 20, today: 1, open: 0, lastAssignedAt: '2026-12-30T08:15:00.000Z' },
    ]);
    // Новое обращение должно уйти оператору A, так как у B уже учтено переданное сегодня обращение
    expect(pickOperator(loads)).toBe(10);
  });

  it('нормализует null в lastAssignedAt и выбирает оператора без взятого сегодня Planfix-обращения', async () => {
    const query = vi.fn(async () => ({
      rows: [
        // Оператор A: ещё ни одного обращения
        { userId: '11', today: 0, open: 0, lastAssignedAt: null },
        // Оператор B: взял сегодня старое обращение Planfix (today = 1, open = 1)
        { userId: '22', today: 1, open: 1, lastAssignedAt: new Date('2026-12-30T09:00:00Z') },
      ],
    }));
    const db = { query } as unknown as Db;

    const loads = await operatorLoads(db, 1, [11, 22], 42, 'Europe/Moscow');
    expect(loads[0]!.lastAssignedAt).toBeNull();
    expect(pickOperator(loads)).toBe(11);
  });
});
