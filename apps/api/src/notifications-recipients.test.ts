import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { notify, notifyMany, RECIPIENTS_SQL } from './notifications.js';

// GitLab #302: получателя могли удалить между выборкой списка и вставкой.
// Вставка обязана сама отсеять исчезнувших — иначе notifications_user_id_fkey
// откатывает транзакцию вызывающего (эскалацию SLA) для всех остальных.
// Здесь — без базы: проверяем, что условие дошло до запроса. Поведение на
// живой базе — в channels/telegram-link.test.ts.

function fakeClient(): { client: pg.PoolClient; query: ReturnType<typeof vi.fn> } {
  const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
  return { client: { query } as unknown as pg.PoolClient, query };
}

const insertOf = (query: ReturnType<typeof vi.fn>): [string, unknown[]] => {
  const call = query.mock.calls.find((c) => String(c[0]).includes('INSERT INTO notifications'));
  if (!call) throw new Error('вставки уведомлений не было');
  return [String(call[0]), call[1] as unknown[]];
};

describe('уведомления: исчезнувший получатель не роняет вставку остальным (#302)', () => {
  it('условие — существует, в этом аккаунте, активен', () => {
    expect(RECIPIENTS_SQL).toContain('FROM users u');
    expect(RECIPIENTS_SQL).toContain('u.id = ANY($2::bigint[])');
    expect(RECIPIENTS_SQL).toContain('u.account_id = $1');
    expect(RECIPIENTS_SQL).toContain(`u.status = 'active'`);
    // Без блокировки начатое, но не зафиксированное удаление роняет внешний ключ.
    expect(RECIPIENTS_SQL).toContain('FOR KEY SHARE');
  });

  it('notifyMany вставляет только живым получателям и не теряет условие видимости записи', async () => {
    const { client, query } = fakeClient();
    await notifyMany(7, [11, 12, 11], 'sla', 'текст', 500, client);
    const [sql, params] = insertOf(query);
    expect(sql).toContain(RECIPIENTS_SQL);
    expect(sql.replace(/\s+/g, ' ')).toContain(`FROM recipients WHERE ($5::bigint IS NULL OR EXISTS (SELECT 1 FROM records r`);
    expect(params).toEqual([7, [11, 12], 'sla', 'текст', 500]);
  });

  it('notify — то же условие', async () => {
    const { client, query } = fakeClient();
    await notify(7, 11, 'comment', 'текст', null, client);
    const [sql, params] = insertOf(query);
    expect(sql).toContain(RECIPIENTS_SQL);
    expect(params).toEqual([7, [11], 'comment', 'текст', null]);
  });

  it('пустой список получателей — вставки нет', async () => {
    const { client, query } = fakeClient();
    await notifyMany(7, [], 'sla', 'текст', null, client);
    expect(query).not.toHaveBeenCalled();
  });
});
