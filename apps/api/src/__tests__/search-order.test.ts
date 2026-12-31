import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ORDER BY «Поиска везде» без живой базы.
 *
 * Регресс (сводная fix/qa-pass-4-6, CI на Postgres): без номера в запросе в
 * ORDER BY попадала константа `false DESC`, и Postgres отвечал «non-integer
 * constant in ORDER BY» — поиск падал на любом тексте. Ключ «совпал номер»
 * должен появляться в сортировке только вместе с номером.
 */
const query = vi.hoisted(() => vi.fn());
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => '' }));
vi.mock('../records/scope.js', () => ({
  withRecordActor: async (_actorId: number | null | undefined, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: async () => ({ hiddenIds: [] }) }));
vi.mock('../task-view-scope.js', () => ({
  resolveTaskViewScope: async () => ({ mode: 'all', userId: null }),
  taskViewScopeSql: () => '',
}));
import { searchRecords } from '../search.js';

const OWNER = { userId: 1, role: 'owner' as const, isStaff: true };

/**
 * Ключи сортировки основного запроса — по запятым верхнего уровня (не внутри
 * скобок). Основной ORDER BY — последний: подзапрос даты договора в списке
 * колонок (GitLab #126) несёт свой «ORDER BY d.id DESC LIMIT 1».
 */
function orderKeys(sql: string): string[] {
  const main = sql.slice(sql.lastIndexOf('ORDER BY'));
  const order = (/ORDER BY([\s\S]*?)LIMIT/.exec(main)?.[1] ?? '').replace(/--.*$/gm, '');
  const keys: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of order) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { keys.push(cur); cur = ''; continue; }
    cur += ch;
  }
  keys.push(cur);
  return keys.map((k) => k.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

beforeEach(() => {
  query.mockReset();
  query.mockImplementation(async (sql: string) => (sql.includes('count(*)')
    ? { rows: [{ n: 0 }], rowCount: 1 }
    : { rows: [], rowCount: 0 }));
});

describe('searchRecords: порядок выдачи', () => {
  it('текст без номера — в ORDER BY нет констант, название с запросом выше веса', async () => {
    await searchRecords('Фтизиатр', OWNER);
    const sql = String(query.mock.calls[1]![0]);
    const keys = orderKeys(sql);
    for (const key of keys) expect(key).not.toMatch(/^(false|true|\$\d+|'[^']*')\s+(ASC|DESC)$/i);
    expect(keys[0]).toMatch(/^lower\(btrim\(coalesce\(r\.title/);
    expect(keys.at(-1)).toBe('r.id DESC');
  });

  it('номер — сначала id, затем seq, затем текст, параметр тот же в выборке и подсчёте', async () => {
    await searchRecords('#60740', OWNER);
    const [sql, params] = query.mock.calls[1]! as [string, unknown[]];
    const idx = params.indexOf(60740) + 1;
    expect(idx).toBeGreaterThan(0);
    expect(orderKeys(sql)[0]).toBe(`CASE WHEN r.id = $${idx} THEN 0 WHEN r.seq = $${idx} THEN 1 ELSE 2 END`);
    const match = `r.id = $${idx} OR r.seq = $${idx}`;
    expect(sql.slice(sql.lastIndexOf('FROM records r'), sql.lastIndexOf('ORDER BY'))).toContain(match);
    expect(String(query.mock.calls[0]![0])).toContain(match);
  });
});
