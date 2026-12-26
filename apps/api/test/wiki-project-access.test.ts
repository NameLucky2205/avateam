// GitLab #309: строгое пересечение видимости вики с правами проекта (project-access.ts),
// шаблоны (is_template), счётчик просмотров, обратимый перенос папок в проекты и RLS
// на таблице журнала dev_wiki_project_migration_log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import {
  createFromTemplate,
  createPage,
  getPage,
  listPages,
  listTemplates,
} from '../src/dev/wiki.js';
import { searchWikiPages } from '../src/dev/wiki-search.js';
import { listPageBacklinks } from '../src/dev/wiki-links.js';
import { setWikiAccess } from '../src/dev/wiki-page-access.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `WIKIPROJ${Date.now()}`;
const createdUsers: number[] = [];
const createdProjects: number[] = [];
let acc = 0;
let accountOwner: Viewer;
let otherAdmin: Viewer;
let grantedMember: Viewer;
let outsiderMember: Viewer;

async function createStaffUser(login: string, role: 'admin' | 'member'): Promise<Viewer> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind, status)
     VALUES ($1, $2, $2, $3, 'staff', 'active') RETURNING id`,
    [acc, `${MARK}-${login}`, role],
  )).rows[0].id);
  createdUsers.push(id);
  return { userId: id, role, isStaff: true };
}

async function createProject(
  title: string,
  creator: Viewer,
  visibility: { mode: 'all' | 'private' | 'selected'; userIds: number[] },
): Promise<number> {
  const rec = (await createRecord(
    {
      objectTypeKey: 'project',
      title: `${MARK} ${title}`,
      data: {},
      projectVisibility: visibility,
    },
    creator.userId,
  )) as { id: number };
  const id = Number(rec.id);
  createdProjects.push(id);
  return id;
}

beforeAll(async () => {
  acc = await accountId();
  accountOwner = { userId: await testActorId(), role: 'owner', isStaff: true };
  otherAdmin = await createStaffUser('other-admin', 'admin');
  grantedMember = await createStaffUser('granted', 'member');
  outsiderMember = await createStaffUser('outsider', 'member');
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM dev_wiki_project_migration_log WHERE account_id = $1 AND batch_id LIKE $2', [acc, `${MARK}%`]);
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
  if (createdProjects.length) {
    await pool.query('DELETE FROM project_access_users WHERE project_id = ANY($1::bigint[])', [createdProjects]);
    await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [createdProjects]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [createdProjects]);
  }
  if (createdUsers.length) {
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [createdUsers]);
  }
  await pool.end();
}, 60000);

describe('Вики проекта: строгое пересечение с project-access.ts (#309)', () => {
  it('скрытый приватный проект невидим посторонним (включая другого админа) в дереве, GET, поиске и backlinks', SLOW, async () => {
    await runWithAccount(acc, async () => {
      const privateProj = await createProject('SecretProject', accountOwner, { mode: 'private', userIds: [] });
      const publicPage = await createPage(
        { title: `${MARK} PublicTarget`, blocks: [{ type: 'text', html: '<p>Открытая цель</p>' }] },
        accountOwner,
      );
      const secretPage = await createPage(
        {
          title: `${MARK} SecretSpec`,
          projectId: privateProj,
          blocks: [{ type: 'text', html: `<p>Секретный план ссылается на [[${MARK} PublicTarget]]</p>` }],
        },
        accountOwner,
      );

      // Создатель проекта видит всё: общее дерево, фильтр проекта, прямой GET, поиск, обратные ссылки.
      expect((await listPages(accountOwner)).map((p) => Number(p.id))).toContain(Number(secretPage.id));
      expect((await listPages(accountOwner, 'wiki', { projectId: privateProj })).map((p) => Number(p.id))).toEqual([Number(secretPage.id)]);
      expect(await getPage(Number(secretPage.id), accountOwner)).not.toBeNull();
      expect((await searchWikiPages(`${MARK} SecretSpec`, accountOwner)).map((h) => h.id)).toContain(Number(secretPage.id));
      expect((await listPageBacklinks(Number(publicPage.id), accountOwner)).map((b) => b.pageId)).toContain(Number(secretPage.id));

      // Посторонний участник и ДРУГОЙ администратор не видят страницу скрытого проекта нигде.
      for (const deniedViewer of [outsiderMember, otherAdmin]) {
        expect((await listPages(deniedViewer)).map((p) => Number(p.id))).not.toContain(Number(secretPage.id));
        await expect(listPages(deniedViewer, 'wiki', { projectId: privateProj })).rejects.toMatchObject({ status: 404 });
        expect(await getPage(Number(secretPage.id), deniedViewer)).toBeNull();
        expect((await searchWikiPages(`${MARK} SecretSpec`, deniedViewer)).map((h) => h.id)).not.toContain(Number(secretPage.id));
        expect((await listPageBacklinks(Number(publicPage.id), deniedViewer)).map((b) => b.pageId)).not.toContain(Number(secretPage.id));
      }
    });
  });

  it('пересечение работает в обе стороны: доступ к проекту не открывает закрытую списком страницу, а список страницы не открывает скрытый проект', SLOW, async () => {
    await runWithAccount(acc, async () => {
      const selectedProj = await createProject('SelectedProject', accountOwner, {
        mode: 'selected',
        userIds: [grantedMember.userId],
      });
      const openInProj = await createPage(
        { title: `${MARK} OpenInSelected`, projectId: selectedProj, blocks: [{ type: 'text', html: '<p>Открыто участникам проекта</p>' }] },
        accountOwner,
      );
      const restrictedInProj = await createPage(
        { title: `${MARK} RestrictedInSelected`, projectId: selectedProj, blocks: [{ type: 'text', html: '<p>Только избранным</p>' }] },
        accountOwner,
      );
      // Выдаём доступ к странице outsiderMember (у него НЕТ доступа к проекту),
      // но НЕ выдаём grantedMember (у него ЕСТЬ доступ к проекту).
      await setWikiAccess(Number(restrictedInProj.id), {
        mode: 'restricted',
        grants: [{ userId: outsiderMember.userId, level: 'view' }],
      }, accountOwner);

      // grantedMember видит openInProj, но НЕ видит restrictedInProj (нет в списке страницы).
      expect(await getPage(Number(openInProj.id), grantedMember)).not.toBeNull();
      expect(await getPage(Number(restrictedInProj.id), grantedMember)).toBeNull();

      // outsiderMember НЕ видит ни openInProj, ни restrictedInProj (нет доступа к проекту!).
      expect(await getPage(Number(openInProj.id), outsiderMember)).toBeNull();
      expect(await getPage(Number(restrictedInProj.id), outsiderMember)).toBeNull();
    });
  });

  it('создание подстраницы наследует project_id родителя, а чтение увеличивает view_count', SLOW, async () => {
    await runWithAccount(acc, async () => {
      const proj = await createProject('ViewCountProject', accountOwner, { mode: 'all', userIds: [] });
      const folder = await createPage(
        { title: `${MARK} FolderInProj`, kind: 'folder', projectId: proj, blocks: [] },
        accountOwner,
      );
      const child = await createPage(
        { title: `${MARK} ChildInProj`, parentId: Number(folder.id), blocks: [{ type: 'text', html: '<p>Тело</p>' }] },
        accountOwner,
      );
      expect(Number(child.projectId)).toBe(proj);

      const first = await getPage(Number(child.id), accountOwner);
      expect(first?.viewCount).toBe(1);
      expect(first?.lastViewedAt).toBeTruthy();

      const second = await getPage(Number(child.id), grantedMember);
      expect(second?.viewCount).toBe(2);
    });
  });
});

describe('Шаблоны вики (is_template) (#309)', () => {
  it('список шаблонов уважает права проекта, а createFromTemplate копирует ветку со сбросом is_template', SLOW, async () => {
    await runWithAccount(acc, async () => {
      const privateProj = await createProject('PrivateTplProj', accountOwner, { mode: 'private', userIds: [] });
      const publicProj = await createProject('PublicTplProj', accountOwner, { mode: 'all', userIds: [] });

      const privateTpl = await createPage(
        { title: `${MARK} PrivateTemplate`, projectId: privateProj, isTemplate: true, blocks: [{ type: 'text', html: '<p>Секрет</p>' }] },
        accountOwner,
      );
      const publicTpl = await createPage(
        { title: `${MARK} PublicTemplate`, isTemplate: true, blocks: [{ type: 'text', html: '<h2>Цель</h2><p>Описание</p>' }] },
        accountOwner,
      );
      await createPage(
        { title: `${MARK} TemplateSubpage`, parentId: Number(publicTpl.id), blocks: [{ type: 'text', html: '<p>Чек-лист</p>' }] },
        accountOwner,
      );

      const outsiderTemplates = await listTemplates(outsiderMember);
      expect(outsiderTemplates.map((t) => t.id)).toContain(Number(publicTpl.id));
      expect(outsiderTemplates.map((t) => t.id)).not.toContain(Number(privateTpl.id));

      const created = await createFromTemplate(
        { templateId: Number(publicTpl.id), title: `${MARK} FromTemplateResult`, projectId: publicProj },
        grantedMember,
      );
      expect(created.isTemplate).toBe(false);
      expect(Number(created.projectId)).toBe(publicProj);
      expect(Number(created.ownerId)).toBe(grantedMember.userId);

      const projPages = await listPages(grantedMember, 'wiki', { projectId: publicProj });
      const childCopy = projPages.find((p) => Number(p.parentId) === Number(created.id));
      expect(childCopy).toBeDefined();
      expect(childCopy?.title).toBe(`${MARK} TemplateSubpage`);
      expect(childCopy?.isTemplate).toBe(false);
      expect(Number(childCopy?.projectId)).toBe(publicProj);
    });
  });
});

describe('RLS журнала переноса вики (#309)', () => {
  it('RLS изолирует dev_wiki_project_migration_log под ролью avateam_app', SLOW, async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      const rlsRow = (await c.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'dev_wiki_project_migration_log'`,
      )).rows[0];
      expect(rlsRow).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

      const accounts = (await c.query<{ id: number }>(
        "INSERT INTO accounts(name) VALUES ('WikiMig RLS A'), ('WikiMig RLS B') RETURNING id",
      )).rows.map((r) => Number(r.id));
      const [accA, accB] = accounts as [number, number];

      const makeDummy = async (aId: number) => {
        const otId = Number((await c.query<{ id: number }>(
          `INSERT INTO object_types(account_id, key, name, base) VALUES ($1, 'project', 'Проект', 'project') RETURNING id`,
          [aId],
        )).rows[0]!.id);
        const recId = Number((await c.query<{ id: number }>(
          `INSERT INTO records(account_id, object_type_id, title) VALUES ($1, $2, 'P') RETURNING id`,
          [aId, otId],
        )).rows[0]!.id);
        const pageId = Number((await c.query<{ id: number }>(
          `INSERT INTO dev_wiki_pages(account_id, title, blocks) VALUES ($1, 'W', '[]'::jsonb) RETURNING id`,
          [aId],
        )).rows[0]!.id);
        return { recId, pageId };
      };

      const a = await makeDummy(accA);
      const b = await makeDummy(accB);
      await c.query(
        `INSERT INTO dev_wiki_project_migration_log(account_id, batch_id, root_folder_id, page_id, new_project_id)
         VALUES ($1, 'rls-a', $2, $2, $3), ($4, 'rls-b', $5, $5, $6)`,
        [accA, a.pageId, a.recId, accB, b.pageId, b.recId],
      );

      await c.query('SET LOCAL ROLE avateam_app');
      await c.query("SELECT set_config('app.current_account', $1, true)", [String(accA)]);
      const seenA = (await c.query<{ batch_id: string }>('SELECT batch_id FROM dev_wiki_project_migration_log')).rows;
      expect(seenA).toEqual([{ batch_id: 'rls-a' }]);

      await c.query('SAVEPOINT deny_cross_insert');
      await expect(
        c.query(
          `INSERT INTO dev_wiki_project_migration_log(account_id, batch_id, root_folder_id, page_id, new_project_id)
           VALUES ($1, 'forbidden', $2, $2, $3)`,
          [accB, b.pageId, b.recId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT deny_cross_insert');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
