import { z } from 'zod';
import { assertMayChangeTask, recordVisibleTo, rightsOfViewer, type Viewer } from '../records.js';
import { assertProjectAccess, canAccessProject } from './project-access.js';
import { createPage } from './wiki.js';
import { assertWikiStaff } from './wiki-access.js';

const id = z.number().int().positive().safe();
export const projectDocumentSchema = z.object({
  projectId: id,
  taskId: id.optional(),
  title: z.string().trim().min(1).max(200),
  template: z.enum(['spec', 'decision', 'retro']),
});

export async function canCreateProjectDocument(projectId: number, viewer: Viewer): Promise<boolean> {
  if (!viewer.isStaff || !(await canAccessProject(projectId, viewer))) return false;
  return (await rightsOfViewer(projectId, viewer))?.edit === true;
}

const sections = {
  spec: ['Цель', 'Требования', 'Критерии приёмки'],
  decision: ['Контекст', 'Варианты', 'Принятое решение', 'Последствия'],
  retro: ['Что получилось', 'Что помешало', 'Что изменим', 'Следующие шаги'],
};

/**
 * Содержимое задачи не копируется. Видимость статьи задаёт её список доступа,
 * а связь с исходной записью видна только при чтении этой записи.
 */
export async function createProjectDocument(input: z.infer<typeof projectDocumentSchema>, viewer: Viewer) {
  assertWikiStaff(viewer);
  const { projectId, taskId } = input;
  await assertProjectAccess(projectId, viewer);
  await assertMayChangeTask(projectId, viewer.userId);
  if (taskId != null) {
    if (!(await recordVisibleTo(taskId, viewer))) {
      throw Object.assign(new Error('Задача не найдена'), { status: 404 });
    }
    await assertMayChangeTask(taskId, viewer.userId);
  }
  const html = sections[input.template].map(name => `<h2>${name}</h2><p></p>`).join('');
  return createPage({ title: input.title, blocks: [{ type: 'text', html }] }, viewer, {
    accessMode: 'restricted',
    async onCreated(client, acc, pageId) {
      // Задачу могли перенести во время заполнения формы. Проверяем тип, проект
      // и корзину под блокировкой в той же транзакции, что вставляет статью.
      const result = await client.query(
        `WITH targets AS (
           SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id
            WHERE r.account_id = $1 AND r.deleted_at IS NULL
              AND ((r.id = $3 AND ot.key = 'project')
                OR (r.id = $4 AND ot.key = 'task' AND r.project_id = $3))
            FOR SHARE OF r
         )
         INSERT INTO dev_wiki_links (account_id, from_page_id, to_record_id, kind)
         SELECT $1, $2, id, 'manual' FROM targets`,
        [acc, pageId, projectId, taskId ?? null],
      );
      if (result.rowCount !== (taskId == null ? 1 : 2)) {
        throw Object.assign(new Error('Проект или задача не найдены'), { status: 404 });
      }
    },
  });
}
