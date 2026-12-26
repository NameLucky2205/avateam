import { afterAll, describe, expect, it } from 'vitest';
import { bypassQuery, pool } from '../src/db.js';

// Миграция 0216: индексы под временные окна (перенос 0068 из origin/main).
// Проверяем форму индексов, а не выбор плана: на тестовой базе выбор между
// подходящими индексами — вопрос статистики (урок 453f0d00).

afterAll(async () => { await pool.end(); });

async function indexDef(name: string): Promise<string | null> {
  const row = (await bypassQuery(
    'SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = $1', [name]
  )).rows[0] as { indexdef: string } | undefined;
  return row?.indexdef ?? null;
}

describe('индексы временных окон (0216)', () => {
  it.each([
    ['idx_records_acct_type_due', 'records', '(account_id, object_type_id, due_at)', 'due_at IS NOT NULL'],
    ['idx_records_acct_due', 'records', '(account_id, due_at)', 'due_at IS NOT NULL'],
    ['idx_records_acct_type_created', 'records', '(account_id, object_type_id, created_at)', null],
    ['idx_record_assignees_user_record', 'record_assignees', '(user_id, record_id)', null],
  ])('%s', async (name, table, columns, predicate) => {
    const def = await indexDef(name);
    expect(def).not.toBeNull();
    expect(def).toContain(`ON public.${table} USING btree ${columns}`);
    if (predicate) expect(def).toContain(predicate);
    else expect(def).not.toContain('WHERE');
  });
});
