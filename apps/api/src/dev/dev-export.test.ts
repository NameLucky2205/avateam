// Тесты выгрузки «Разработки» и проекта целиком в XLSX/CSV с соблюдением RBAC,
// прав на поля (field_permissions) и прав на вики (GitLab #347).

import PizZip from 'pizzip';
import { DOMParser } from '@xmldom/xmldom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, setStatus, type Viewer } from '../records.js';
import { setFieldPermissions, getFieldPermissions } from '../permissions.js';
import { createBoard, moveRecord } from './boards.js';
import { createPage } from './wiki.js';
import { addManualRecordWikiLink } from './wiki-links.js';
import { exportBoardView, exportProjectFull, exportTasksView, parseExportAssigneeIds } from './dev-export.js';
import { buildSafeCsv, buildXlsx, sanitizeFormulaCell, sanitizeSheetName } from './xlsx-writer.js';

const SLOW = { timeout: 60_000 };

/** Распаковать XLSX и вернуть имена листов + сырой XML каждого листа. */
function parseXlsx(buf: Buffer): { sheetNames: string[]; sheetsXml: Map<string, string> } {
  const zip = new PizZip(buf);
  const wbXml = zip.file('xl/workbook.xml')?.asText() ?? '';
  const doc = new DOMParser().parseFromString(wbXml, 'application/xml');
  const sheetEls = doc.getElementsByTagName('sheet');
  const sheetNames: string[] = [];
  const sheetsXml = new Map<string, string>();
  for (let i = 0; i < sheetEls.length; i += 1) {
    const name = sheetEls[i]?.getAttribute('name') ?? '';
    sheetNames.push(name);
    const xml = zip.file(`xl/worksheets/sheet${i + 1}.xml`)?.asText() ?? '';
    sheetsXml.set(name, xml);
  }
  return { sheetNames, sheetsXml };
}

describe('GitLab #347: чистые функции XLSX/CSV и защита от formula injection', () => {
  it('отклоняет весь фильтр вместо потери части исполнителей или выгрузки всех задач', () => {
    const fifty = Array.from({ length: 50 }, (_, i) => 10000000 + i);
    expect(parseExportAssigneeIds(fifty.join(','))).toEqual(fifty);
    expect(parseExportAssigneeIds('1, 2,1')).toEqual([1, 2]);
    expect(parseExportAssigneeIds(undefined)).toBeUndefined();
    expect(() => parseExportAssigneeIds('1', 2)).toThrow('один фильтр');
    expect(() => parseExportAssigneeIds([...fifty, 51].join(','))).toThrow('не более 50');
    for (const bad of ['', ' ', '1,,2', '1,x', 'abc', '1.2', '1e2', '0', '-1', '9007199254740992']) {
      expect(() => parseExportAssigneeIds(bad)).toThrow('Неверный список');
    }
  });

  it('экранирует формульные префиксы в CSV и XLSX и корректно санитизирует имена листов', () => {
    expect(sanitizeFormulaCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(sanitizeFormulaCell('+1+2')).toBe("'+1+2");
    expect(sanitizeFormulaCell('-cmd')).toBe("'-cmd");
    expect(sanitizeFormulaCell('@evil')).toBe("'@evil");
    expect(sanitizeFormulaCell('Обычный текст')).toBe('Обычный текст');

    const used = new Set<string>();
    expect(sanitizeSheetName('Релиз: [v1.0/a*b?]', used)).toBe('Релиз v1.0 a b');
    expect(sanitizeSheetName('Релиз: [v1.0/a*b?]', used)).toBe('Релиз v1.0 a b (2)');
    expect(sanitizeSheetName('Очень длинное название листа которое превышает лимит 31 символ', used).length).toBeLessThanOrEqual(31);

    const csv = buildSafeCsv([{ name: 'Задачи', headers: ['Название'], rows: [['=HYPERLINK("http://x")']] }]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=HYPERLINK(");

    const xlsx = buildXlsx([{ name: 'Задачи', headers: ['Название', 'Оценка'], rows: [['=1+1', 5]] }]);
    const parsed = parseXlsx(xlsx);
    expect(parsed.sheetNames).toEqual(['Задачи']);
    expect(parsed.sheetsXml.get('Задачи')).toContain('&apos;=1+1');
    expect(parsed.sheetsXml.get('Задачи')).toContain('<v>5</v>');
  });
});

describe('GitLab #347: интеграция на реальной PostgreSQL (RBAC, field_permissions, вики и 4-листовой проект)', () => {
  const tag = `exp-347-${Date.now()}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdWikiIds: number[] = [];
  const createdTimeIds: number[] = [];
  let savedTaskFieldPerms: Awaited<ReturnType<typeof getFieldPermissions>> = [];
  let ownerViewer: Viewer;
  let memberViewer: Viewer;
  let publicProjectId: number;
  let privateProjectId: number;
  let boardId: number;
  let columnId: number;
  let memberCardId: number;
  let ownerCardId: number;
  let otherColumnCardId: number;
  let milestoneId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      const memberRow = (await pool.query<{ id: number }>(
        `INSERT INTO users (account_id, login, name, role, status)
         VALUES (1, $1, 'Участник Экспорт', 'member', 'active')
         RETURNING id`,
        [`${tag}-member`],
      )).rows[0]!;
      createdUserIds.push(Number(memberRow.id));
      memberViewer = { userId: Number(memberRow.id), role: 'member', isStaff: true };

      savedTaskFieldPerms = await getFieldPermissions('task');
      // Скрываем от member поля severity и fixedInRelease — они не должны попасть ни в заголовки, ни в ячейки!
      await setFieldPermissions('task', [
        { fieldKey: 'severity', role: 'member', canView: false, canEdit: false },
        { fieldKey: 'fixedInRelease', role: 'member', canView: false, canEdit: false },
      ]);

      const pubProj = await createRecord(
        { objectTypeKey: 'project', title: `Проект Экспорт ${tag}`, data: {}, assigneeIds: [] },
        ownerViewer.userId,
      );
      publicProjectId = Number(pubProj.id);
      createdRecordIds.push(publicProjectId);

      const privProj = await createRecord(
        {
          objectTypeKey: 'project',
          title: `Приватный Экспорт ${tag}`,
          data: {},
          assigneeIds: [],
          projectVisibility: { mode: 'private', userIds: [] },
        },
        ownerViewer.userId,
      );
      privateProjectId = Number(privProj.id);
      createdRecordIds.push(privateProjectId);

      const stdBoard = await createBoard(
        { name: `Доска ${tag}`, kind: 'standard', projectId: publicProjectId },
        ownerViewer.userId,
        ownerViewer,
      );
      boardId = stdBoard.id;
      createdBoardIds.push(boardId);

      const msBoard = await createBoard(
        { name: `Вехи ${tag}`, kind: 'milestones', projectId: publicProjectId },
        ownerViewer.userId,
        ownerViewer,
      );
      createdBoardIds.push(msBoard.id);

      // Задача с потенциальной формулой в названии и скрытыми для member полями
      const t1 = await createRecord(
        {
          objectTypeKey: 'task',
          title: `=CMD|calc ${tag}`,
          projectId: publicProjectId,
          dueAt: '2026-12-28T10:00:00.000Z',
          data: {
            _dev: true,
            severity: 'SECRET_SEV_CRITICAL',
            fixedInRelease: 'SECRET_REL_999',
            component: 'backend',
            estimate: 8,
          },
          assigneeIds: [memberViewer.userId],
        },
        ownerViewer.userId,
      );
      columnId = stdBoard.columns[0]!.id;
      memberCardId = Number(t1.id);
      createdRecordIds.push(memberCardId);
      await moveRecord(memberCardId, columnId, ownerViewer.userId, 1, undefined, ownerViewer);

      async function placeTask(title: string, targetColumn: number): Promise<number> {
        const task = await createRecord({
          objectTypeKey: 'task', title: `${title} ${tag}`, projectId: publicProjectId,
          data: { _dev: true }, assigneeIds: [ownerViewer.userId],
        }, ownerViewer.userId);
        const id = Number(task.id);
        createdRecordIds.push(id);
        await moveRecord(id, targetColumn, ownerViewer.userId, 2, undefined, ownerViewer);
        return id;
      }
      ownerCardId = await placeTask('Вторая карточка', columnId);
      otherColumnCardId = await placeTask('Другая колонка', stdBoard.columns[1]!.id);

      // Веха + выполненная подзадача
      const msCard = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Веха Alpha ${tag}`,
          projectId: publicProjectId,
          dueAt: '2026-12-30T10:00:00.000Z',
          data: { _dev: true },
          assigneeIds: [memberViewer.userId],
        },
        ownerViewer.userId,
      );
      milestoneId = Number(msCard.id);
      createdRecordIds.push(milestoneId);
      await moveRecord(Number(msCard.id), msBoard.columns[0]!.id, ownerViewer.userId, 1, undefined, ownerViewer);

      const sub = await createRecord(
        {
          objectTypeKey: 'task',
          title: `Подзадача вехи ${tag}`,
          projectId: publicProjectId,
          parentId: Number(msCard.id),
          dueAt: '2026-12-29T10:00:00.000Z',
          data: { _dev: true },
          assigneeIds: [memberViewer.userId],
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(sub.id));
      await setStatus(Number(sub.id), 'done', ownerViewer.userId, { role: 'owner' });

      // Учёт времени по задаче
      const te = (await pool.query<{ id: number }>(
        `INSERT INTO time_entries (account_id, record_id, user_id, minutes, note, spent_on)
         VALUES (1, $1, $2, 90, $3, '2026-12-10') RETURNING id`,
        [Number(t1.id), memberViewer.userId, `Работа по экспорту ${tag}`],
      )).rows[0]!;
      createdTimeIds.push(Number(te.id));

      // Две статьи вики, привязанные к проекту: открытая и «только администраторам»
      const pubWiki = await createPage(
        {
          title: `Публичная документация ${tag}`,
          blocks: [{ type: 'text', html: `<p>Открытый текст ${tag}</p>` }],
        },
        ownerViewer,
      );
      createdWikiIds.push(pubWiki.id);
      await addManualRecordWikiLink(publicProjectId, pubWiki.id, ownerViewer);

      const secretWiki = await createPage(
        {
          title: `Секретные ключи ${tag}`,
          blocks: [{ type: 'text', html: `<p>TOP_SECRET_WIKI_BODY_${tag}</p>` }],
        },
        ownerViewer,
      );
      createdWikiIds.push(secretWiki.id);
      await pool.query('UPDATE dev_wiki_pages SET admin_only = true WHERE id = $1 AND account_id = 1', [secretWiki.id]);
      await addManualRecordWikiLink(publicProjectId, secretWiki.id, ownerViewer);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      // Восстановить исходные field_permissions для task
      await pool.query(
        `DELETE FROM field_permissions
          WHERE account_id = 1 AND role = 'member' AND field_key IN ('severity', 'fixedInRelease')
            AND object_type_id = (SELECT id FROM object_types WHERE account_id = 1 AND key = 'task' LIMIT 1)`,
      );
      if (savedTaskFieldPerms.length > 0) {
        await setFieldPermissions('task', savedTaskFieldPerms);
      }
      if (createdTimeIds.length > 0) {
        await pool.query('DELETE FROM time_entries WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdTimeIds]);
      }
      if (createdWikiIds.length > 0) {
        await pool.query('DELETE FROM dev_wiki_links WHERE account_id = 1 AND from_page_id = ANY($1::bigint[])', [createdWikiIds]);
        await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdWikiIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM record_locations WHERE account_id = 1 AND board_id = ANY($1::bigint[])', [createdBoardIds]);
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM project_access WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [createdUserIds]);
        await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM users WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdUserIds]);
      }
    });
  }, SLOW.timeout);

  it('выгружает срезы списка и доски с одинаковыми ID в CSV и XLSX', SLOW, async () => {
    await runWithAccount(1, async () => {
      const ids = [memberCardId, ownerCardId];
      await pool.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'auditor')", [memberCardId, ownerViewer.userId]);
      try {
        for (const [filters, expected] of [
          [{ taskScope: 'mine' }, [ownerCardId]],
          [{ taskScope: 'created' }, ids],
          [{ taskScope: 'watching' }, [memberCardId]],
          [{ taskScope: 'user', taskUserId: memberViewer.userId }, [memberCardId]],
        ] as const) {
          for (const format of ['csv', 'xlsx'] as const) {
            for (const file of [
              await exportTasksView(format, filters, ownerViewer, ids),
              await exportBoardView(boardId, format, filters, ownerViewer, ids),
            ]) {
              const text = format === 'csv' ? file.body.toString('utf8') : [...parseXlsx(file.body).sheetsXml.values()].join('');
              expect(text.match(/AVA-\d+/g)).toEqual(expected.map(id => 'AVA-' + id));
            }
          }
        }
        await expect(exportTasksView('csv', { taskScope: 'user', taskUserId: ownerViewer.userId }, memberViewer, ids))
          .rejects.toMatchObject({ status: 403 });
      } finally {
        await pool.query("DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'", [memberCardId, ownerViewer.userId]);
      }
    });
  });

  it('сверяет id с доской, колонкой, срезом и правами, сохраняет порядок без дублей', async () => {
    await runWithAccount(1, async () => {
      const ids = [otherColumnCardId, ownerCardId, memberCardId, ownerCardId, milestoneId];
      const csv = await exportBoardView(boardId, 'csv', { columnId }, ownerViewer, ids);
      const text = csv.body.toString('utf8');
      expect(text).toContain(`=CMD|calc ${tag}`);
      expect(text.match(/Вторая карточка/g)).toHaveLength(1);
      expect(text.indexOf('Вторая карточка')).toBeLessThan(text.indexOf('=CMD|calc'));
      expect(text).not.toContain('Другая колонка');
      expect(text).not.toContain('Веха Alpha');
      expect(csv.filename).toContain('Бэклог');

      const board = await exportBoardView(boardId, 'csv', {}, ownerViewer, [memberCardId, milestoneId]);
      expect(board.body.toString('utf8')).toContain('=CMD|calc');
      expect(board.body.toString('utf8')).not.toMatch(/Вторая карточка|Веха Alpha/);
      const tasks = await exportTasksView('csv', {}, ownerViewer, [ownerCardId, memberCardId, ownerCardId]);
      const taskText = tasks.body.toString('utf8');
      expect(taskText.match(/Вторая карточка/g)).toHaveLength(1);
      expect(taskText.indexOf('Вторая карточка')).toBeLessThan(taskText.indexOf('=CMD|calc'));
      expect(taskText).not.toContain('Другая колонка');
      const noTasks = await exportTasksView('csv', {}, ownerViewer, []);
      expect(noTasks.body.toString('utf8')).not.toContain('AVA-');
      const empty = await exportBoardView(boardId, 'csv', {}, ownerViewer, []);
      expect(empty.body.toString('utf8')).not.toContain('AVA-');

      const xlsx = await exportBoardView(boardId, 'xlsx', { columnId, taskScope: 'mine' }, memberViewer, ids);
      const sheet = parseXlsx(xlsx.body).sheetsXml.get('Бэклог');
      expect(sheet).toContain('backend');
      expect(sheet).not.toMatch(/Вторая карточка|SECRET_SEV_CRITICAL|SECRET_REL_999/);
      await expect(exportBoardView(boardId, 'csv', {
        columnId, taskScope: 'user', taskUserId: ownerViewer.userId,
      }, memberViewer, ids)).rejects.toMatchObject({ status: 403 });
    });
  }, SLOW.timeout);

  it('соблюдает field_permissions для member в CSV и XLSX и блокирует фильтр по скрытому полю', async () => {
    await runWithAccount(1, async () => {
      // Owner видит скрытые от member поля и в CSV, и в XLSX
      const ownerCsv = await exportBoardView(boardId, 'csv', {}, ownerViewer);
      const ownerCsvText = ownerCsv.body.toString('utf8');
      expect(ownerCsvText.startsWith('\uFEFF')).toBe(true);
      expect(ownerCsvText).toContain('Серьёзность');
      expect(ownerCsvText).toContain('SECRET_SEV_CRITICAL');
      expect(ownerCsvText).toContain('SECRET_REL_999');
      expect(ownerCsvText).toContain(`'=CMD|calc ${tag}`);

      const ownerXlsx = await exportBoardView(boardId, 'xlsx', {}, ownerViewer);
      const ownerParsed = parseXlsx(ownerXlsx.body);
      const ownerSheetXml = ownerParsed.sheetsXml.get(ownerParsed.sheetNames[0]!) ?? '';
      expect(ownerSheetXml).toContain('Серьёзность');
      expect(ownerSheetXml).toContain('SECRET_SEV_CRITICAL');
      expect(ownerSheetXml).toContain('SECRET_REL_999');

      // Member НЕ получает скрытые поля ни в заголовках, ни в ячейках CSV и XLSX!
      const memberCsv = await exportBoardView(boardId, 'csv', {}, memberViewer);
      const memberCsvText = memberCsv.body.toString('utf8');
      expect(memberCsvText).toContain('backend');
      expect(memberCsvText).not.toContain('Серьёзность');
      expect(memberCsvText).not.toContain('Исправлено в');
      expect(memberCsvText).not.toContain('SECRET_SEV_CRITICAL');
      expect(memberCsvText).not.toContain('SECRET_REL_999');

      const memberXlsx = await exportBoardView(boardId, 'xlsx', {}, memberViewer);
      const memberParsed = parseXlsx(memberXlsx.body);
      const memberSheetXml = memberParsed.sheetsXml.get(memberParsed.sheetNames[0]!) ?? '';
      expect(memberSheetXml).toContain('backend');
      expect(memberSheetXml).not.toContain('Серьёзность');
      expect(memberSheetXml).not.toContain('Исправлено в');
      expect(memberSheetXml).not.toContain('SECRET_SEV_CRITICAL');
      expect(memberSheetXml).not.toContain('SECRET_REL_999');

      // Попытка member отфильтровать по скрытому полю → 403
      await expect(
        exportBoardView(boardId, 'csv', { severity: 'SECRET_SEV_CRITICAL' }, memberViewer),
      ).rejects.toMatchObject({ status: 403 });

      // Выгрузка /tasks?scope=mine для member тоже соблюдает field_permissions
      const mineCsv = await exportTasksView('csv', { projectId: publicProjectId, scope: 'mine' }, memberViewer);
      const mineText = mineCsv.body.toString('utf8');
      expect(mineText).toContain('backend');
      expect(mineText).not.toContain('SECRET_SEV_CRITICAL');
      expect(mineText).not.toContain('SECRET_REL_999');
    });
  }, SLOW.timeout);

  it('экспорт проекта целиком: 4 листа XLSX, 404 на приватный проект и RBAC вики-статей', async () => {
    await runWithAccount(1, async () => {
      // Приватный проект для member → 404
      await expect(exportProjectFull(privateProjectId, 'xlsx', memberViewer)).rejects.toMatchObject({ status: 404 });

      // Owner получает все 4 листа включая admin_only статью вики
      const ownerFile = await exportProjectFull(publicProjectId, 'xlsx', ownerViewer);
      const ownerWb = parseXlsx(ownerFile.body);
      expect(ownerWb.sheetNames).toEqual(['Задачи', 'Вехи', 'Вики', 'Время']);
      expect(ownerWb.sheetsXml.get('Задачи')).toContain('SECRET_SEV_CRITICAL');
      expect(ownerWb.sheetsXml.get('Вехи')).toContain(`Веха Alpha ${tag}`);
      expect(ownerWb.sheetsXml.get('Вики')).toContain(`Публичная документация ${tag}`);
      expect(ownerWb.sheetsXml.get('Вики')).toContain(`Секретные ключи ${tag}`);
      expect(ownerWb.sheetsXml.get('Время')).toContain(`Работа по экспорту ${tag}`);
      expect(ownerWb.sheetsXml.get('Время')).toContain('<v>90</v>');

      // Member получает 4 листа, но БЕЗ скрытых полей и БЕЗ admin_only статьи вики!
      const memberFile = await exportProjectFull(publicProjectId, 'xlsx', memberViewer);
      const memberWb = parseXlsx(memberFile.body);
      expect(memberWb.sheetNames).toEqual(['Задачи', 'Вехи', 'Вики', 'Время']);
      expect(memberWb.sheetsXml.get('Задачи')).not.toContain('SECRET_SEV_CRITICAL');
      expect(memberWb.sheetsXml.get('Задачи')).not.toContain('Серьёзность');
      expect(memberWb.sheetsXml.get('Вехи')).toContain(`Веха Alpha ${tag}`);
      expect(memberWb.sheetsXml.get('Вики')).toContain(`Публичная документация ${tag}`);
      expect(memberWb.sheetsXml.get('Вики')).not.toContain(`Секретные ключи ${tag}`);
      expect(memberWb.sheetsXml.get('Вики')).not.toContain(`TOP_SECRET_WIKI_BODY_${tag}`);
      expect(memberWb.sheetsXml.get('Время')).toContain(`Работа по экспорту ${tag}`);

      // CSV проекта содержит 4 секции с BOM и теми же ограничениями прав
      const memberCsv = await exportProjectFull(publicProjectId, 'csv', memberViewer);
      const csvText = memberCsv.body.toString('utf8');
      expect(csvText.startsWith('\uFEFF')).toBe(true);
      expect(csvText).toContain('=== Задачи ===');
      expect(csvText).toContain('=== Вехи ===');
      expect(csvText).toContain('=== Вики ===');
      expect(csvText).toContain('=== Время ===');
      expect(csvText).not.toContain('SECRET_SEV_CRITICAL');
      expect(csvText).not.toContain(`TOP_SECRET_WIKI_BODY_${tag}`);
    });
  }, SLOW.timeout);
});
