import { describe, expect, it } from 'vitest';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { notHiddenSql } from '../dev/project-access.js';

/**
 * Аудит скорости 22.10.2026: видимость проектов в горячих запросах — списками,
 * посчитанными один раз (readScopeOf), а не рекурсивными обходами. Здесь —
 * что со списками в SQL не остаётся ни одного обхода, правила участника
 * (memberScopeSql) на месте, а номера параметров сходятся с массивом.
 */
const member: Viewer = { userId: 81, role: 'member', isStaff: true };
const owner: Viewer = { userId: 1, role: 'owner', isStaff: true };

function bindings(sql: string): number[] {
  return [...new Set([...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

describe('recordReadScopeSql со списками видимости', () => {
  it('без списков — обходы проектов в запросе, как раньше', () => {
    const params: unknown[] = [7];
    const sql = recordReadScopeSql(member, params);
    expect(sql.match(/WITH RECURSIVE/g)).toHaveLength(2);
  });

  it('участник со списками — ни одного обхода, допущенные и скрытые — параметрами', () => {
    const params: unknown[] = [7];
    const sql = recordReadScopeSql(member, params, { hiddenIds: [5, 6], memberProjectIds: [9] });
    expect(sql).not.toContain('WITH RECURSIVE');
    expect(sql).toContain('NOT (r.id = ANY($3::bigint[]))');
    // Правило участника то же: команда, автор, исполнитель, проект — и допущенные проекты списком.
    expect(sql).toContain('r.author_id=$2');
    expect(sql).toContain('r.id = ANY($4::bigint[])');
    expect(params).toEqual([7, 81, [5, 6], [9]]);
    expect(bindings(sql)).toEqual([2, 3, 4]);
  });

  it('пустой список допущенных — проектного допуска нет, а не «всё видно»', () => {
    const params: unknown[] = [];
    const sql = recordReadScopeSql(member, params, { hiddenIds: [], memberProjectIds: [] });
    expect(sql).toContain('OR FALSE)');
    expect(params).toEqual([81]);
    // Фрагмент начинается с «AND»: поиск срезает его регуляркой /^AND\s+/,
    // и ведущий пробел давал «AND  AND EXISTS» — синтаксическую ошибку.
    expect(sql.startsWith('AND EXISTS')).toBe(true);
  });

  it('администратор с пустым списком закрытых — без условия и без лишних параметров', () => {
    const params: unknown[] = [7];
    expect(recordReadScopeSql(owner, params, { hiddenIds: [] }).trim()).toBe('');
    expect(params).toEqual([7]);
  });
});

describe('notHiddenSql', () => {
  it('пустой список — условия нет, параметр не добавляется', () => {
    const params: unknown[] = [];
    expect(notHiddenSql('b.project_id', [], params)).toBe('TRUE');
    expect(params).toEqual([]);
  });

  it('доска без проекта проходит, доска закрытого проекта — нет', () => {
    const params: unknown[] = [1];
    expect(notHiddenSql('b.project_id', [3, 4], params))
      .toBe('((b.project_id) IS NULL OR NOT ((b.project_id) = ANY($2::bigint[])))');
    expect(params).toEqual([1, [3, 4]]);
  });
});
