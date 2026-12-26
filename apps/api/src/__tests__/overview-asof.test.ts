import { describe, expect, it } from 'vitest';
import { amountAtLateralSql, amountAtSql, assigneeAtSql, dueAtLateralSql } from '../overview-asof.js';

// GitLab #47: фрагменты «на момент» — значения только $-параметрами, а
// дописанные задним числом назначения (бэкфилл, Planfix) не считаются сменой.
describe('SQL «на момент» для Обзора', () => {
  it('исполнитель на момент: первая смена после момента, иначе нынешний состав', () => {
    const sql = assigneeAtSql('$7', '$3', 'assignee');
    expect(sql).toContain("jsonb_build_object('userId', $7::bigint)");
    expect(sql).toContain('aa.created_at >= $3');
    expect(sql).toContain("aa.payload->>'role' = 'assignee'");
    expect(sql).toContain("ra.role = 'assignee'");
    expect(sql).toContain("aa.payload ? 'backfill'");
    // Без COALESCE `NULL = 'planfix'` и NOT(…) отбрасывали все обычные назначения.
    expect(sql).toContain("COALESCE(aa.payload->>'source', '') = 'planfix'");
  });

  it('любая роль — без фильтра по роли', () => {
    const sql = assigneeAtSql('$4', '$3', null);
    expect(sql).not.toContain("'role' =");
    expect(sql).not.toContain('ra.role');
  });

  it('срок и сумма — из первой правки после момента', () => {
    expect(dueAtLateralSql('$3')).toContain("ch->>'key' = 'dueAt'");
    expect(dueAtLateralSql('$3')).toContain('fa.created_at >= $3');
    expect(dueAtLateralSql('$3', 'd')).toMatch(/\) d ON true$/);
    expect(amountAtLateralSql('$3')).toContain("ch->>'key' = 'amount'");
    expect(amountAtSql()).toContain('amt_t.amount_text');
  });
});
