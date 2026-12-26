import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { projectDetail, projectRows } from '../src/dev/project-analytics.js';
import { codeModeOfRecord, getProjectCode, projectRepoOptions, saveProjectCode } from '../src/dev/project-code.js';
import { projectTaskKeys } from '../src/dev/project-key.js';
import { testActorId } from './task-fixture.js';

/**
 * GitLab #358 на живой базе: признак «Продукт», «Где код» и репозитории проекта
 * сохраняются, читаются в карточке и списке проектов и не трогают чужие проекты.
 */
const MARK = `PRODUCT${Date.now()}`;
const SLOW = { timeout: 60000 };

let acc = 0;
let actor = 0;
let owner: Viewer;
let projectId = 0;
let otherId = 0;
let taskId = 0;
let repoId = 0;

async function record(typeKey: string, title: string, project: number | null = null): Promise<number> {
  return Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, project_id)
     SELECT $1, id, $2, $3, $4 FROM object_types WHERE account_id = $1 AND key = $5 LIMIT 1 RETURNING id`,
    [acc, `${MARK} ${title}`, actor, project, typeKey])).rows[0].id);
}

beforeAll(async () => {
  acc = await accountId();
  actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  projectId = await record('project', 'продукт');
  otherId = await record('project', 'сосед');
  // В списке проектов видны только проекты с задачами.
  taskId = await record('task', 'задача', projectId);
  repoId = Number((await pool.query(
    `INSERT INTO git_repos (account_id, provider, base_url, project_path, title, origin)
     VALUES ($1, 'gitlab', 'https://git.example.test', $2, 'Тестовый репозиторий', 'manual') RETURNING id`,
    [acc, `team/${MARK.toLowerCase()}`])).rows[0].id);
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM git_repos WHERE id = $1', [repoId]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[taskId, projectId, otherId]]);
  } catch {
    /* ignore cleanup failure */
  }
});

describe('продукт и код проекта (GitLab #358)', () => {
  it('у нетронутого проекта — не продукт и «не указано»', SLOW, async () => {
    expect(await getProjectCode(projectId, owner)).toEqual({ kind: null, isProduct: false, taskKey: null, parentId: null, isProductRoot: false, productGaps: [], product: null, summary: '', customer: '', customerRecord: null, logoUrl: null, codeMode: null, externalUrl: '', repos: [] });
    expect((await projectRepoOptions()).some((r) => r.id === repoId)).toBe(true);
  });

  it('сохраняет продукт с репозиторием и отдаёт его в карточке и списке', SLOW, async () => {
    const saved = await saveProjectCode(projectId, { isProduct: true, codeMode: 'gitlab', repoIds: [repoId] }, owner);
    expect(saved).toMatchObject({ kind: 'internal', isProduct: true, codeMode: 'gitlab', externalUrl: '' });
    expect(saved.repos).toEqual([
      { id: repoId, name: 'Тестовый репозиторий', url: `https://git.example.test/team/${MARK.toLowerCase()}` },
    ]);
    expect((await projectDetail(projectId, 4, owner))?.code).toEqual(saved);
    const row = (await projectRows(4, owner)).find((r) => r.projectId === projectId);
    expect(row).toMatchObject({ isProduct: true, codeMode: 'gitlab' });
    // Сосед не изменился.
    expect(await getProjectCode(otherId, owner)).toEqual({ kind: null, isProduct: false, taskKey: null, parentId: null, isProductRoot: false, productGaps: [], product: null, summary: '', customer: '', customerRecord: null, logoUrl: null, codeMode: null, externalUrl: '', repos: [] });
  });

  it('смена на внешний репозиторий убирает свои репозитории', SLOW, async () => {
    const saved = await saveProjectCode(projectId, {
      isProduct: true, codeMode: 'external', externalUrl: 'https://github.com/team/app', repoIds: [repoId],
    }, owner);
    expect(saved).toEqual({ kind: 'internal', isProduct: true, taskKey: null, parentId: null, isProductRoot: false, productGaps: [], product: null, summary: '', customer: '', customerRecord: null, logoUrl: null, codeMode: 'external', externalUrl: 'https://github.com/team/app', repos: [] });
  });

  it('отклоняет чужой репозиторий и запись, которая не проект', SLOW, async () => {
    await expect(saveProjectCode(projectId, { codeMode: 'gitlab', repoIds: [2147483000] }, owner))
      .rejects.toMatchObject({ status: 400 });
    await expect(saveProjectCode(taskId, { isProduct: true }, owner)).rejects.toMatchObject({ status: 404 });
    // Неудачная попытка ничего не испортила.
    expect((await getProjectCode(projectId, owner)).codeMode).toBe('external');
  });

  it('задача знает, где код её проекта; у проекта без настройки — «не указано»', SLOW, async () => {
    await saveProjectCode(projectId, { isProduct: false, codeMode: 'none' }, owner);
    expect(await codeModeOfRecord(taskId)).toBe('none');
    await saveProjectCode(projectId, { isProduct: true, codeMode: 'external', externalUrl: 'https://github.com/acme/app' }, owner);
    expect(await codeModeOfRecord(taskId)).toBe('external');
    expect(await codeModeOfRecord(otherId)).toBeNull();
  });

  it('ключ задач: выдаётся одному проекту, после смены прежний остаётся читаемым', SLOW, async () => {
    const rnd = () => Math.random().toString(36).replace(/[^a-z0-9]/g, '').slice(2, 7).toUpperCase().padEnd(5, 'X');
    const first = `T${rnd()}`;
    const second = `U${rnd()}`;
    expect((await saveProjectCode(projectId, { taskKey: first.toLowerCase() }, owner)).taskKey).toBe(first);
    // Запрос без поля (старый клиент) ключ не снимает.
    expect((await saveProjectCode(projectId, { kind: 'internal' }, owner)).taskKey).toBe(first);
    expect((await projectRows(4, owner)).find((r) => r.projectId === projectId)?.taskKey).toBe(first);
    // Второму проекту тот же ключ не отдаём.
    await expect(saveProjectCode(otherId, { taskKey: first }, owner)).rejects.toMatchObject({ status: 400 });
    expect((await getProjectCode(otherId, owner)).taskKey).toBeNull();
    // Смена ключа: оба остаются известны разбору коммитов; вернуться к прежнему можно.
    expect((await saveProjectCode(projectId, { taskKey: second }, owner)).taskKey).toBe(second);
    expect(await projectTaskKeys()).toEqual(expect.arrayContaining([first, second]));
    await expect(saveProjectCode(otherId, { taskKey: first }, owner)).rejects.toMatchObject({ status: 400 });
    expect((await saveProjectCode(projectId, { taskKey: first }, owner)).taskKey).toBe(first);
    // Снять ключ: задачи снова AVA-…, прежние ключи по-прежнему читаются.
    expect((await saveProjectCode(projectId, { taskKey: null }, owner)).taskKey).toBeNull();
    expect(await projectTaskKeys()).toEqual(expect.arrayContaining([first, second]));
  });

  it('вложенность: проект входит в другой, круг и сам в себя запрещены, задача родителем быть не может', SLOW, () => runWithAccount(acc, async () => {
    // Видимость родителя проверяется правами человека — нужен контекст аккаунта, как в запросе.
    // Вложенным делаем проект с задачей: в список проектов попадают только проекты с задачами.
    expect((await saveProjectCode(projectId, { parentId: otherId }, owner)).parentId).toBe(otherId);
    // Запрос без поля (старый клиент) родителя не снимает.
    expect((await saveProjectCode(projectId, {}, owner)).parentId).toBe(otherId);
    expect((await projectRows(4, owner)).find((r) => r.projectId === projectId)?.parentId).toBe(otherId);
    await expect(saveProjectCode(otherId, { parentId: projectId }, owner)).rejects.toMatchObject({ status: 400 });
    await expect(saveProjectCode(otherId, { parentId: otherId }, owner)).rejects.toMatchObject({ status: 400 });
    await expect(saveProjectCode(otherId, { parentId: taskId }, owner)).rejects.toMatchObject({ status: 400 });
    expect((await getProjectCode(otherId, owner)).parentId).toBeNull();
    expect((await saveProjectCode(projectId, { parentId: null }, owner)).parentId).toBeNull();
  }));

  it('описание и заказчик: сохраняются, запрос без полей их не стирает', SLOW, async () => {
    const saved = await saveProjectCode(projectId, { summary: '  Пилот у заказчика ', customer: 'ООО Ромашка' }, owner);
    expect(saved).toMatchObject({ summary: 'Пилот у заказчика', customer: 'ООО Ромашка' });
    expect(await saveProjectCode(projectId, { kind: 'external' }, owner))
      .toMatchObject({ kind: 'external', summary: 'Пилот у заказчика', customer: 'ООО Ромашка' });
    expect(await saveProjectCode(projectId, { summary: '', customer: '' }, owner)).toMatchObject({ summary: '', customer: '' });
  });
});
