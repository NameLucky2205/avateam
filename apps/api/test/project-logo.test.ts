import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { getProjectCode, saveProjectCode } from '../src/dev/project-code.js';
import { getProjectLogo, removeProjectLogo, saveProjectLogo } from '../src/dev/project-logo.js';
import { normalizeAvatar } from '../src/user-avatar.js';
import { testActorId } from './task-fixture.js';

/** GitLab #372 на живой базе: логотип проекта сохраняется, отдаётся, убирается и не задевает остальные настройки. */
const MARK = `PLOGO${Date.now()}`;
const SLOW = { timeout: 60000 };

let acc = 0;
let actor = 0;
let owner: Viewer;
let projectId = 0;

beforeAll(async () => {
  acc = await accountId();
  actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  projectId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id)
     SELECT $1, id, $2, $3 FROM object_types WHERE account_id = $1 AND key = 'project' LIMIT 1 RETURNING id`,
    [acc, `${MARK} проект`, actor])).rows[0].id);
}, SLOW.timeout);

afterAll(async () => {
  try { await pool.query('DELETE FROM records WHERE id = $1', [projectId]); } catch { /* уборка не должна ронять прогон */ }
});

describe('логотип проекта на базе (GitLab #372)', () => {
  it('сохраняется у проекта без настроек, отдаётся, заменяется и убирается; описание при этом цело', SLOW, async () => {
    expect(await getProjectLogo(projectId)).toBeNull();
    expect((await getProjectCode(projectId, owner)).logoUrl).toBeNull();

    const png = await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 200, g: 30, b: 30 } } }).png().toBuffer();
    const jpeg = await normalizeAvatar(png);
    const saved = await saveProjectLogo(projectId, jpeg, actor);
    expect(saved.logoUrl).toMatch(new RegExp(`^/api/projects/${projectId}/logo\\?v=[a-f0-9]{64}$`));
    expect((await getProjectLogo(projectId))?.equals(jpeg)).toBe(true);
    expect((await getProjectCode(projectId, owner)).logoUrl).toBe(saved.logoUrl);

    // Сохранение остальных настроек логотип не стирает, и наоборот.
    await saveProjectCode(projectId, { summary: 'Описание' }, owner);
    expect((await getProjectCode(projectId, owner)).logoUrl).toBe(saved.logoUrl);

    const other = await normalizeAvatar(
      await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 10, g: 200, b: 10 } } }).png().toBuffer());
    const replaced = await saveProjectLogo(projectId, other, actor);
    expect(replaced.logoUrl).not.toBe(saved.logoUrl);

    await removeProjectLogo(projectId, actor);
    expect(await getProjectLogo(projectId)).toBeNull();
    const code = await getProjectCode(projectId, owner);
    expect([code.logoUrl, code.summary]).toEqual([null, 'Описание']);
  });

  it('несуществующему проекту логотип не сохранить', SLOW, async () => {
    await expect(saveProjectLogo(2147483000, Buffer.from([1]), actor)).rejects.toMatchObject({ status: 404 });
  });
});
