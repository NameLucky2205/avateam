import { describe, expect, it } from 'vitest';
import { amountAtLateralSql, amountAtSql, assigneeAtSql, authorAtSql, dueAtLateralSql } from '../overview-asof.js';
import { taskViewScopeAtSql } from '../task-view-scope.js';

// GitLab #47, #612, #614: фрагменты «на момент» — значения только $-параметрами,
// дописанные задним числом назначения (бэкфилл, Planfix) не считаются сменой,
// массовые правки data_quality не искажают прошлое, а срезы «Я постановщик» и
// «Наблюдаю» восстанавливаются по своим ролям.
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
    // #612: старые записи data_quality/missing_assignee трактуются как добавление в момент правки.
    expect(sql).toContain("'data_quality'");
    expect(sql).toContain("'missing_assignee'");
  });

  it('наблюдатель на момент (#614): фильтрует по роли auditor и не смешивает с missing_assignee', () => {
    const sql = assigneeAtSql('$7', '$3', 'auditor');
    expect(sql).toContain("aa.payload->>'role' = 'auditor'");
    expect(sql).toContain("ra.role = 'auditor'");
    expect(sql).not.toContain("'missing_assignee'");
  });

  it('постановщик на момент (#614): берёт old из field_change по authorId, иначе r.author_id', () => {
    const sql = authorAtSql('$5', '$3');
    expect(sql).toContain("ch->>'key' = 'authorId'");
    expect(sql).toContain('fa.created_at >= $3');
    expect(sql).toContain('r.author_id = $5::bigint');
  });

  it('taskViewScopeAtSql (#614) выбирает условие по каждому срезу', () => {
    const pCreated: unknown[] = ['acc'];
    const createdSql = taskViewScopeAtSql({ mode: 'created', userId: 11 }, pCreated, '$3', true);
    expect(pCreated).toEqual(['acc', 11]);
    expect(createdSql).toContain("ch->>'key' = 'authorId'");
    expect(createdSql).not.toContain("role = 'assignee'");

    const pWatching: unknown[] = ['acc'];
    const watchingSql = taskViewScopeAtSql({ mode: 'watching', userId: 12 }, pWatching, '$3', true);
    expect(pWatching).toEqual(['acc', 12]);
    expect(watchingSql).toContain("ra.role = 'auditor'");
    expect(watchingSql).not.toContain("ra.role = 'assignee'");

    const pMine: unknown[] = ['acc'];
    const mineSql = taskViewScopeAtSql({ mode: 'mine', userId: 13 }, pMine, '$3', true);
    expect(mineSql).toContain("ra.role = 'assignee'");

    const pAll: unknown[] = ['acc'];
    expect(taskViewScopeAtSql({ mode: 'all', userId: null }, pAll, '$3', true)).toBe('');
  });

  it('любая роль — без фильтра по роли', () => {
    const sql = assigneeAtSql('$4', '$3', null);
    expect(sql).not.toContain("'role' =");
    expect(sql).not.toContain('ra.role');
  });

  it('срок и сумма — из первой правки после момента (включая старые data_quality/missing_due #612)', () => {
    const dueSql = dueAtLateralSql('$3');
    expect(dueSql).toContain("ch->>'key' = 'dueAt'");
    expect(dueSql).toContain('fa.created_at >= $3');
    expect(dueSql).toContain('"check":"missing_due"');
    expect(dueAtLateralSql('$3', 'd')).toMatch(/\) d ON true$/);
    expect(amountAtLateralSql('$3')).toContain("ch->>'key' = 'amount'");
    expect(amountAtSql()).toContain('amt_t.amount_text');
  });
});
