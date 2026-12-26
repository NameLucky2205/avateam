import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createRecord, type Viewer } from '../src/records.js';
import { applyTaskTemplate, listTaskTemplates, saveTaskTemplate } from '../src/task-templates.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

const marker = `TemplateParent31-${Date.now()}-`;
const slow = { timeout: 60_000 };
let viewer: Viewer;
let partyId: number;

beforeAll(async () => {
  const userId = await testActorId();
  viewer = { userId, role: 'owner', isStaff: true };
  partyId = Number((await createRecord({
    objectTypeKey: 'counterparty', title: marker + 'контрагент', data: {}, assigneeIds: [],
  }, userId)).id);
}, slow.timeout);

afterAll(async () => {
  await pool.query("DELETE FROM task_templates WHERE name LIKE $1 || '%'", [marker]);
  await pool.query("UPDATE records SET parent_id=NULL, counterparty_id=NULL WHERE title LIKE $1 || '%'", [marker]);
  await pool.query("DELETE FROM records WHERE title LIKE $1 || '%'", [marker]);
}, slow.timeout);

describe('шаблон задачи из карточки #31', () => {
  it.each(['deal', 'contract'] as const)('сохраняет дерево и чек-лист в %s', slow, async (objectTypeKey) => {
    const name = marker + objectTypeKey;
    const parentId = Number((await createRecord({
      objectTypeKey, title: name, counterpartyId: partyId, assigneeIds: [viewer.userId],
      data: objectTypeKey === 'deal' ? { next_action: 'Обсудить договор' } : {},
    }, viewer.userId)).id);
    await saveTaskTemplate(viewer, name, {
      title: name + '-root', checklist: ['Сверить даты'], children: [{ title: name + '-child' }],
    });
    const template = (await listTaskTemplates(viewer, null, parentId)).find(t => t.name === name);
    expect(template).toBeDefined();
    const result = await applyTaskTemplate(viewer, template!.id, { parentId, dueAt: TEST_DUE_AT });
    expect(result.created).toBe(2);
    const rows = (await pool.query(
      'SELECT id, parent_id, title, data FROM records WHERE id=$1 OR parent_id=$1 ORDER BY id', [result.id],
    )).rows;
    expect(rows.map(r => [r.title, Number(r.parent_id)])).toEqual([
      [name + '-root', parentId], [name + '-child', result.id],
    ]);
    expect(rows[0].data.checklist).toEqual([{ text: 'Сверить даты', done: false }]);
  });

  it('не создаёт задачу у контрагента по подменённому номеру', slow, async () => {
    await expect(applyTaskTemplate(viewer, 'spec', { parentId: partyId, dueAt: TEST_DUE_AT }))
      .rejects.toMatchObject({ status: 404 });
  });
});
