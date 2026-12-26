import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { getRecord, recordVisibleTo, listRecords, searchRecordsByFilter, type Viewer } from './records.js';
import { searchRecords } from './search.js';
import { findTool } from './mcp/tools.js';
import { getChronicle } from './chronicle.js';

// Один смешанный набор: поиск без типа обязан применять права типа каждой
// строки, а не права первого найденного типа. Проверяем реальные SQL под RLS.
const MARK = `READACCESS${Date.now()}`;
const SLOW = { timeout: 60000 };
const types: Array<{ id: number; key: string; scope: string; ids: number[] }> = [];
const users: number[] = [];
let team: number;
let viewer: Viewer;

beforeAll(async () => {
  const acc = await accountId();
  for (const suffix of ['viewer', 'other']) {
    users.push((await pool.query(
      `INSERT INTO users(account_id,login,name) VALUES($1,$2,$2) RETURNING id`, [acc, `${MARK}${suffix}`]
    )).rows[0].id);
  }
  viewer = { userId: users[0]!, role: 'member', isStaff: true };
  team = (await pool.query('INSERT INTO teams(account_id,name) VALUES($1,$2) RETURNING id', [acc, MARK])).rows[0].id;
  await pool.query('INSERT INTO team_members(team_id,user_id) VALUES($1,$2)', [team, viewer.userId]);
  for (const scope of ['default', 'own', 'team', 'blocked']) {
    const key = `${MARK}${scope}`;
    const ot = (await pool.query(
      `INSERT INTO object_types(account_id,key,name,base) VALUES($1,$2,$2,'task') RETURNING id`, [acc, key]
    )).rows[0].id;
    const fixture = { id: ot, key, scope, ids: [] as number[] };
    types.push(fixture);
    if (scope !== 'default') await pool.query(
      `INSERT INTO object_permissions(account_id,object_type_id,role,can_view,row_scope)
       VALUES($1,$2,'member',$3,$4)`, [acc, ot, scope !== 'blocked', scope === 'blocked' ? 'all' : scope]
    );
    // Порядок: автор, исполнитель, команда, участник проекта, посторонний.
    for (let i = 0; i < 5; i++) {
      fixture.ids.push((await pool.query(
        `INSERT INTO records(account_id,object_type_id,title,author_id,team_id,project_id)
         VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
        [acc, ot, `${MARK} item ${scope} ${i}`, i === 0 ? viewer.userId : users[1],
          i === 2 ? team : null, i === 3 ? fixture.ids[0] : null]
      )).rows[0].id);
    }
    await pool.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'assignee')", [fixture.ids[1], viewer.userId]);
  }
  // По действию на каждую запись — для общей хроники (автор — посторонний).
  await pool.query(
    `INSERT INTO record_actions (record_id, type, text, author_id)
     SELECT id, 'comment', $2, $3 FROM unnest($1::bigint[]) AS id`,
    [types.flatMap(t => t.ids), `${MARK} действие`, users[1]]
  );
}, 60000);

afterAll(async () => {
  const ids = types.flatMap(t => t.ids);
  if (ids.length) await pool.query('DELETE FROM records WHERE id=ANY($1::bigint[])', [ids]);
  if (types.length) await pool.query('DELETE FROM object_types WHERE id=ANY($1::bigint[])', [types.map(t => t.id)]);
  if (team) await pool.query('DELETE FROM team_members WHERE team_id=$1', [team]);
  if (team) await pool.query('DELETE FROM teams WHERE id=$1', [team]);
  if (users.length) await pool.query('DELETE FROM users WHERE id=ANY($1::bigint[])', [users]);
  await pool.end();
});

const sortedIds = (rows: Array<{ id: number }>) => rows.map(r => r.id).sort((a, b) => a - b);
function allowed(t: typeof types[number]): number[] {
  return (t.scope === 'blocked' ? [] : t.scope === 'own' ? t.ids.slice(0, 2)
    : t.scope === 'team' ? [t.ids[2]!] : t.ids.slice(0, 4)).sort((a, b) => a - b);
}

describe('единые права чтения (#60308, #60309)', () => {
  it.each(['default', 'own', 'team', 'blocked'])('%s: список, карточка и поиск согласованы', SLOW, async scope => {
    const t = types.find(t => t.scope === scope)!;
    const expected = allowed(t);
    expect(sortedIds(await listRecords(t.key, viewer))).toEqual(expected);
    const typed = await searchRecordsByFilter(viewer, { objectTypeKey: t.key });
    expect(sortedIds(typed.data)).toEqual(expected);
    expect(typed.meta.total).toBe(expected.length);
    for (const id of t.ids) {
      expect(!!await getRecord(id, viewer)).toBe(expected.includes(id));
      expect(await recordVisibleTo(id, viewer)).toBe(expected.includes(id));
    }
  });

  it('сохраняет id связей, но скрывает подписи запрещённого типа при чтении карточки', SLOW, async () => {
    const own = types.find(t => t.scope === 'default')!.ids[0]!;
    const hidden = types.find(t => t.scope === 'blocked')!.ids[0]!;
    try {
      await pool.query(`UPDATE records SET counterparty_id=$2, parent_id=$2, contact_id=$2, project_id=$2 WHERE id=$1`, [own, hidden]);
      const record = await getRecord(own, viewer);
      expect(record).not.toBeNull();
      for (const key of ['counterpartyId', 'parentId', 'contactId', 'projectId']) expect(record[key]).toBe(hidden);
      for (const key of ['counterpartyName', 'parentTitle', 'contactName', 'projectName']) expect(record[key]).toBeNull();
    } finally {
      await pool.query('UPDATE records SET counterparty_id=NULL, parent_id=NULL, contact_id=NULL, project_id=NULL WHERE id=$1', [own]);
    }
  });

  it('смешанный поиск и его total учитывают права каждого типа, включая MCP', SLOW, async () => {
    const expected = types.flatMap(allowed).sort((a, b) => a - b);
    const allIds = new Set(types.flatMap(t => t.ids));
    // Остальные файлы CI создают и удаляют строки того же аккаунта параллельно.
    // Сравниваем один смешанный набор, а не две версии всей живой базы.
    const filter = { logic: 'AND', items: [{ field: 'title', op: 'contains', value: MARK }] };
    const cross = await searchRecordsByFilter(viewer, { limit: 200, filter });
    expect(sortedIds(cross.data.filter(r => allIds.has(r.id)))).toEqual(expected);
    // Догрузка страниц без count(*): те же строки, total не считается.
    const noTotal = await searchRecordsByFilter(viewer, { limit: 200, withTotal: false, filter });
    expect(noTotal.meta.total).toBeNull();
    expect(sortedIds(noTotal.data)).toEqual(sortedIds(cross.data));
    const global = await searchRecords(MARK, viewer, { limit: 100 });
    expect(sortedIds(global.data)).toEqual(expected);
    expect(global.meta.total).toBe(expected.length);
    const mcp = await findTool('search_records')!.handler({ query: MARK }, viewer) as typeof global;
    expect(sortedIds(mcp.data)).toEqual(expected);
    expect(mcp.meta.total).toBe(expected.length);
    const blocked = types.find(t => t.scope === 'blocked')!;
    await expect(findTool('get_record')!.handler({ id: blocked.ids[0] }, viewer)).rejects.toMatchObject({ status: 404 });
    const page = await searchRecords(MARK, viewer, { page: 2, limit: 2 });
    expect(page.data).toHaveLength(2);
    expect(page.meta.total).toBe(expected.length);
    expect(page.data.every(r => expected.includes(r.id))).toBe(true);
  });

  // Лента кросс-типовая: участник не должен читать действия по типу, закрытому
  // ему правами, даже когда он автор/исполнитель записи (8571f0a2 в origin/main).
  it('общая хроника применяет права типа и row_scope каждой записи', SLOW, async () => {
    const expected = types.flatMap(allowed).sort((a, b) => a - b);
    const ids = (items: Array<{ recordId: number }>) => [...new Set(items.map(i => i.recordId))].sort((a, b) => a - b);
    const member = await getChronicle(viewer, { q: MARK, limit: 500 });
    expect(ids(member.items)).toEqual(expected);
    const owner = await getChronicle({ ...viewer, role: 'owner' }, { q: MARK, limit: 500 });
    expect(ids(owner.items)).toEqual(types.flatMap(t => t.ids).sort((a, b) => a - b));
  });

  it.each(['owner', 'admin'] as const)('%s сохраняет доступ независимо от ограничений member', SLOW, async role => {
    const elevated = { ...viewer, role };
    const expected = types.flatMap(t => t.ids).sort((a, b) => a - b);
    expect(sortedIds((await searchRecords(MARK, elevated, { limit: 100 })).data)).toEqual(expected);
    for (const t of types) expect(await getRecord(t.ids[4]!, elevated)).not.toBeNull();
  });
});
