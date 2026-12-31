// Перенос направления из тегов (GitLab #359, #781): расчёт и интеграция с БД.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  disciplineFromTags, disciplineLabel, isCodeDiscipline, normalizeTaskDiscipline, TASK_DISCIPLINE_OPTIONS,
} from '@avateam/shared';
import { bypassQuery, pool, runWithAccount } from '../db.js';
import { updateRecord } from '../records.js';
import { disciplinesInTags, planDisciplineTransfer, resolveAmbiguous, transferDisciplineFromTags } from './discipline-from-tags.js';

describe('направление работы', () => {
  it('понимает написания из тегов боевых досок', () => {
    expect(normalizeTaskDiscipline('Frontend')).toBe('frontend');
    expect(normalizeTaskDiscipline(' Mobile  Dev ')).toBe('mobile');
    expect(normalizeTaskDiscipline('UX')).toBe('design');
    expect(normalizeTaskDiscipline('UX/UI')).toBe('design');
    expect(normalizeTaskDiscipline('Management')).toBe('management');
    expect(normalizeTaskDiscipline('Motion')).toBe('motion');
    // Статусы и серьёзность, которые вели тегами, направлением не становятся.
    expect(normalizeTaskDiscipline('Можно тестировать')).toBeNull();
    expect(normalizeTaskDiscipline('баг')).toBeNull();
    expect(normalizeTaskDiscipline('EPIC')).toBeNull();
    expect(normalizeTaskDiscipline(7)).toBeNull();
  });

  it('подписи и признак «результат — код»', () => {
    expect(disciplineLabel('design')).toBe('UX/UI');
    expect(disciplineLabel('чужое')).toBe('—');
    expect(isCodeDiscipline('backend')).toBe(true);
    expect(isCodeDiscipline('management')).toBe(false);
    expect(isCodeDiscipline(null)).toBeNull();
    expect(TASK_DISCIPLINE_OPTIONS.filter((o) => !o.code).map((o) => o.value))
      .toEqual(['design', 'motion', 'management', 'content', 'docs']);
  });

  it('из тегов берёт направление, только если оно одно', () => {
    expect(disciplineFromTags(['Frontend', 'EPIC', '3'])).toBe('frontend');
    expect(disciplineFromTags(['UX', 'UX/UI'])).toBe('design');
    expect(disciplineFromTags(['Frontend', 'Backend'])).toBeNull();
    expect(disciplineFromTags(['EPIC'])).toBeNull();
    expect(disciplineFromTags(null)).toBeNull();
  });
});

describe('план переноса из тегов', () => {
  it('считает, кому что достанется, а спорные и без тегов оставляет человеку', () => {
    const { assign, report } = planDisciplineTransfer([
      { id: 1, title: 'Кнопка', tags: ['Frontend'] },
      { id: 2, title: 'Презентация', tags: ['Management', 'EPIC'] },
      { id: 3, title: 'Сквозная', tags: ['Frontend', 'Backend', 'Mobile Dev'] },
      { id: 4, title: 'Без тегов', tags: [] },
      { id: 5, title: 'Статус тегом', tags: ['Можно тестировать'] },
      { id: 6, title: 'Ролик', tags: ['Motion'] },
    ]);
    expect(assign).toEqual([
      { id: 1, discipline: 'frontend' }, { id: 2, discipline: 'management' }, { id: 6, discipline: 'motion' },
    ]);
    expect(report.candidates).toBe(6);
    expect(report.ambiguous).toBe(1);
    expect(report.untagged).toBe(2);
    expect(report.byDiscipline).toMatchObject({ frontend: 1, management: 1, motion: 1, backend: 0 });
    expect(report.sample[1]).toEqual({ recordId: 2, title: 'Презентация', tags: ['Management', 'EPIC'], discipline: 'management' });
  });

describe('спорные задачи: теги называют несколько направлений', () => {
  const rows = [
    { id: 1, title: 'Форма', tags: ['Frontend'] },
    { id: 2, title: 'Фулстек', tags: ['Backend', 'EPIC', 'Frontend'] },
    { id: 3, title: 'Фулстек 2', tags: ['Frontend', 'Backend'] },
    { id: 4, title: 'Ведёт менеджер', tags: ['Management', 'Backend'] },
    { id: 5, title: 'Без тегов', tags: ['EPIC'] },
  ];

  it('порядок направлений — как в тегах, без повторов', () => {
    expect(disciplinesInTags(['Backend', 'EPIC', 'Frontend', 'backend'])).toEqual(['backend', 'frontend']);
    expect(disciplinesInTags(null)).toEqual([]);
  });

  it('правила: skip оставляет человеку, first берёт первый тег, priority — ремесло раньше управления', () => {
    expect(resolveAmbiguous(['management', 'backend'], 'skip')).toBeNull();
    expect(resolveAmbiguous(['management', 'backend'], 'first')).toBe('management');
    expect(resolveAmbiguous(['management', 'backend'], 'priority')).toBe('backend');
    expect(resolveAmbiguous(['backend', 'frontend'], 'priority')).toBe('frontend');
    expect(resolveAmbiguous(['backend'], 'priority')).toBeNull();
  });

  it('по умолчанию спорные не трогаются, но сочетания посчитаны', () => {
    const { assign, report } = planDisciplineTransfer(rows);
    expect(assign).toEqual([{ id: 1, discipline: 'frontend' }]);
    expect(report).toMatchObject({ ambiguous: 3, resolved: 0, untagged: 1, ambiguousMode: 'skip' });
    expect(report.ambiguousCombos).toEqual([
      { disciplines: ['frontend', 'backend'], count: 2, resolvesTo: null },
      { disciplines: ['backend', 'management'], count: 1, resolvesTo: null },
    ]);
  });

  it('«по первому тегу» решает по порядку тегов задачи', () => {
    const { assign, report } = planDisciplineTransfer(rows, 'first');
    expect(assign).toEqual([
      { id: 1, discipline: 'frontend' }, { id: 2, discipline: 'backend' },
      { id: 3, discipline: 'frontend' }, { id: 4, discipline: 'management' },
    ]);
    expect(report).toMatchObject({ ambiguous: 0, resolved: 3, untagged: 1 });
  });

  it('«по приоритету» решает одинаково для сочетания и показывает исход', () => {
    const { assign, report } = planDisciplineTransfer(rows, 'priority');
    expect(assign.map((a) => a.discipline)).toEqual(['frontend', 'frontend', 'frontend', 'backend']);
    expect(report.byDiscipline).toMatchObject({ frontend: 3, backend: 1, management: 0 });
    expect(report.ambiguousCombos.map((c) => c.resolvesTo)).toEqual(['frontend', 'backend']);
  });
});
});

describe('отмена переноса не стирает направление, выбранное вручную (#781)', () => {
  const tag = `disc781-${Date.now()}`;
  let accId = 0;
  let ownerId = 0;
  let taskOtId = 0;
  let boardId = 0;
  let colId = 0;

  beforeAll(async () => {
    accId = Number((await bypassQuery<{ id: string | number }>(
      `INSERT INTO accounts (name) VALUES ($1) RETURNING id`, [tag],
    )).rows[0]!.id);
    ownerId = Number((await bypassQuery<{ id: string | number }>(
      `INSERT INTO users (account_id, login, name, role, status) VALUES ($1, $2, 'Owner 781', 'owner', 'active') RETURNING id`,
      [accId, `${tag}-owner`],
    )).rows[0]!.id);
    taskOtId = Number((await bypassQuery<{ id: string | number }>(
      `INSERT INTO object_types (account_id, key, name, base) VALUES ($1, 'task', 'Задача', 'task') RETURNING id`,
      [accId],
    )).rows[0]!.id);
    boardId = Number((await bypassQuery<{ id: string | number }>(
      `INSERT INTO boards (account_id, name, created_by) VALUES ($1, $2, $3) RETURNING id`,
      [accId, `Board ${tag}`, ownerId],
    )).rows[0]!.id);
    colId = Number((await bypassQuery<{ id: string | number }>(
      `INSERT INTO board_columns (account_id, board_id, name, position) VALUES ($1, $2, 'Backlog', 0) RETURNING id`,
      [accId, boardId],
    )).rows[0]!.id);
  }, 60_000);

  afterAll(async () => {
    if (!accId) return;
    await bypassQuery('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE account_id = $1)', [accId]);
    await bypassQuery('DELETE FROM domain_events WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM record_actions WHERE record_id IN (SELECT id FROM records WHERE account_id = $1)', [accId]);
    await bypassQuery('DELETE FROM record_locations WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM records WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM board_columns WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM boards WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM object_types WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM users WHERE account_id = $1', [accId]);
    await bypassQuery('DELETE FROM accounts WHERE id = $1', [accId]);
  }, 60_000);

  async function seedBoardTask(title: string, data: Record<string, unknown>): Promise<number> {
    const id = Number((await pool.query<{ id: string | number }>(
      `INSERT INTO records (account_id, object_type_id, title, author_id, data)
       VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
      [accId, taskOtId, title, ownerId, JSON.stringify({ _dev: true, ...data })],
    )).rows[0]!.id);
    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary) VALUES ($1, $2, $3, $4, true)`,
      [accId, id, boardId, colId],
    );
    return id;
  }

  async function readData(id: number): Promise<Record<string, unknown>> {
    return (await pool.query<{ data: Record<string, unknown> }>(
      'SELECT data FROM records WHERE id = $1', [id],
    )).rows[0]!.data;
  }

  it('ручное изменение направления снимает _disciplineSource (даже при передаче полного data) и защищает задачу от отмены', async () => {
    await runWithAccount(accId, async () => {
      const untouchedId = await seedBoardTask('Не трогали', { tags: ['Frontend'] });
      const editedId = await seedBoardTask('Поменяли вручную', { tags: ['Frontend'] });
      const unrelatedEditId = await seedBoardTask('Меняли другое поле', { tags: ['QA'] });
      // Имитация задачи с прода после переноса 12.12.2026: метка _disciplineSource осталась,
      // но в истории уже есть ручной field_change по discipline.
      const legacyEditedId = await seedBoardTask('Прод: уже меняли до фикса', {
        tags: ['Frontend'],
        discipline: 'backend',
        _disciplineSource: 'tags',
      });
      await pool.query(
        `INSERT INTO record_actions (record_id, author_id, type, payload)
         VALUES ($1, $2, 'field_change', $3::jsonb)`,
        [legacyEditedId, ownerId, JSON.stringify({ changes: [{ key: 'discipline', label: 'Направление', old: 'frontend', new: 'backend' }] })],
      );
      // Задача, которую раньше очищали (new: null), а потом заполнил перенос — её отмена снимать должна.
      const clearedBeforeTransferId = await seedBoardTask('Очищали до переноса', { tags: ['DevOps'] });
      await pool.query(
        `INSERT INTO record_actions (record_id, author_id, type, payload)
         VALUES ($1, $2, 'field_change', $3::jsonb)`,
        [clearedBeforeTransferId, ownerId, JSON.stringify({ changes: [{ key: 'discipline', label: 'Направление', old: 'qa', new: null }] })],
      );

      // 1. Применяем перенос из тегов.
      const applied = await transferDisciplineFromTags({ dryRun: false });
      expect(applied.changed).toBe(4);
      expect(await readData(editedId)).toMatchObject({
        discipline: 'frontend',
        _disciplineSource: 'tags',
        _disciplineFromTags: 'frontend',
      });

      // 2. Вручную меняем направление на Backend, как делает DevTaskPanel.vue (с полным spread прежнего data, включая _disciplineSource!).
      const editedBefore = await readData(editedId);
      await updateRecord(editedId, { data: { ...editedBefore, discipline: 'backend' } }, ownerId);
      const editedAfter = await readData(editedId);
      expect(editedAfter.discipline).toBe('backend');
      expect(editedAfter._disciplineSource).toBeUndefined();
      expect(editedAfter._disciplineFromTags).toBeUndefined();

      // 3. Редактируем несвязанное поле component с полным spread — _disciplineSource сохраняется.
      const unrelatedBefore = await readData(unrelatedEditId);
      await updateRecord(unrelatedEditId, { data: { ...unrelatedBefore, component: 'api' } }, ownerId);
      expect((await readData(unrelatedEditId))._disciplineSource).toBe('tags');

      // 4. Предпросмотр отмены считает только 3 нетронутых задачи (untouched, unrelatedEdit, clearedBeforeTransfer).
      const undoPreview = await transferDisciplineFromTags({ dryRun: true, undo: true });
      expect(undoPreview.candidates).toBe(3);

      // 5. Выполняем отмену переноса.
      const undone = await transferDisciplineFromTags({ dryRun: false, undo: true });
      expect(undone.changed).toBe(3);

      // У нетронутых направление снято, у обеих вручную изменённых — сохранено!
      expect((await readData(untouchedId)).discipline).toBeUndefined();
      expect((await readData(unrelatedEditId)).discipline).toBeUndefined();
      expect((await readData(clearedBeforeTransferId)).discipline).toBeUndefined();
      expect((await readData(editedId)).discipline).toBe('backend');
      expect((await readData(legacyEditedId)).discipline).toBe('backend');

      // Повторный предпросмотр отмены показывает 0 кандидатов.
      expect((await transferDisciplineFromTags({ dryRun: true, undo: true })).candidates).toBe(0);
    });
  }, 60_000);
});
