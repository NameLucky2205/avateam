// MCP-инструменты связей между записями: создать, удалить, посмотреть список (Milestone #25, #319).
//
// Делегирует хранение и чтение в ../links.ts, предварительно проверяя права
// чтения и редактирования на ОБЕИХ записях (source и target): агент не может
// привязать карточку к недоступной ему записи или обойти права типа объекта.

import { pool } from '../db.js';
import { addLink, deleteLink, listLinks, type LinkKind } from '../links.js';
import { can } from '../permissions.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { assertMayChangeTask, getRecord, isRecordAuditor, updateRecordWithoutResult, type Viewer } from '../records.js';
import { normalizeTaskResultUrl, normalizeTaskResults, recordUpdateSchema, TASK_RESULTS_MAX, t } from '@avateam/shared';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  NOT_FOUND,
  optionalEnum,
  optionalId,
  optionalString,
  requireId,
  requireString,
  type McpTool,
} from './args.js';

/** Допустимые виды связи в MCP (включая duplicate из смежной ветки). */
export const MCP_LINK_KINDS = ['rel', 'depends', 'blocks', 'duplicate'] as const;
export type McpLinkKind = (typeof MCP_LINK_KINDS)[number];

/**
 * Проверить видимость ВСЕХ указанных концов связи (до любых 403, чтобы не создавать
 * оракул существования) и право редактировать каждую запись (staff, не наблюдатель,
 * can('edit'), права на задачу/обращение).
 */
async function assertLinkEndpointsEditable(
  entries: ReadonlyArray<{ id: number; label: string }>,
  viewer: Viewer,
  uniformNotFoundLabel?: string,
): Promise<void> {
  if (viewer.isStaff === false) {
    throw FORBIDDEN(t('Доступно сотрудникам'));
  }
  const loaded: Array<{ id: number; objectTypeKey: string }> = [];
  for (const entry of entries) {
    const record = await getRecord(entry.id, viewer);
    if (!record) throw NOT_FOUND(uniformNotFoundLabel ?? entry.label);
    loaded.push({ id: entry.id, objectTypeKey: record.objectTypeKey });
  }
  for (const rec of loaded) {
    if (!(await can(rec.objectTypeKey, viewer.role, 'edit'))) {
      throw FORBIDDEN(t('Недостаточно прав: редактирование записей типа «{v0}» запрещено', { v0: rec.objectTypeKey }));
    }
    if (await isRecordAuditor(rec.id, viewer.userId)) {
      throw FORBIDDEN('Роль «наблюдатель» на этой записи — доступно только чтение');
    }
    await assertMayChangeTask(rec.id, viewer.userId);
    await assertMayHandleTicket(rec.id, { userId: viewer.userId, role: viewer.role });
  }
}

/** Проверить, что viewer видит запись и имеет право её редактировать (не наблюдатель, с правами на задачу/обращение). */
export async function assertLinkEndpointEditable(
  recordId: number,
  label: string,
  viewer: Viewer,
): Promise<void> {
  await assertLinkEndpointsEditable([{ id: recordId, label }], viewer);
}

export const linkTools: McpTool[] = [
  {
    name: 'link_records',
    description:
      'Связать две записи: rel (связана), depends (зависит от), blocks (блокирует) или duplicate (дубликат). '
      + 'Требует права чтения и редактирования на обе записи (sourceId и targetId).',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'integer', minimum: 1, description: 'id исходной записи' },
        targetId: { type: 'integer', minimum: 1, description: 'id целевой записи' },
        kind: { type: 'string', enum: [...MCP_LINK_KINDS], description: 'Вид связи: rel | depends | blocks | duplicate' },
      },
      required: ['sourceId', 'targetId', 'kind'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const sourceId = requireId(obj, 'sourceId');
      const targetId = requireId(obj, 'targetId');
      const kind = requireString(obj, 'kind');
      if (!(MCP_LINK_KINDS as readonly string[]).includes(kind)) {
        throw new InvalidToolArgs(t('Поле "kind" — одно из: {v0}', { v0: MCP_LINK_KINDS.join(', ') }));
      }
      if (sourceId === targetId) {
        throw new InvalidToolArgs('Нельзя связать запись саму с собой');
      }

      await assertLinkEndpointsEditable([
        { id: sourceId, label: 'Исходная запись' },
        { id: targetId, label: 'Целевая запись' },
      ], viewer);

      const links = await addLink(sourceId, targetId, kind as LinkKind, viewer);
      return { ok: true, sourceId, targetId, kind, links };
    },
  },
  {
    name: 'unlink_records',
    description:
      'Удалить связь между записями по linkId либо по паре sourceId + targetId (и опциональному kind). '
      + 'Производные связи (контрагент/проект/родитель) не удаляются. Требует права редактирования на обе записи.',
    inputSchema: {
      type: 'object',
      properties: {
        linkId: { type: 'integer', minimum: 1, description: 'id связи из list_links' },
        sourceId: { type: 'integer', minimum: 1, description: 'id исходной записи (если не передан linkId)' },
        targetId: { type: 'integer', minimum: 1, description: 'id целевой записи (если не передан linkId)' },
        kind: { type: 'string', enum: [...MCP_LINK_KINDS], description: 'Вид связи для точного удаления по паре записей' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const linkId = optionalId(obj, 'linkId');
      const sourceId = optionalId(obj, 'sourceId');
      const targetId = optionalId(obj, 'targetId');
      const kind = optionalEnum(obj, 'kind', MCP_LINK_KINDS);

      if (linkId !== undefined) {
        if (sourceId !== undefined || targetId !== undefined || kind !== undefined) {
          throw new InvalidToolArgs('Укажите либо linkId, либо пару sourceId + targetId');
        }
        const row = (await pool.query<{ fromId: number; toId: number }>(
          'SELECT from_id AS "fromId", to_id AS "toId" FROM record_links WHERE id = $1',
          [linkId]
        )).rows[0];
        if (!row) throw NOT_FOUND('Связь');
        await assertLinkEndpointsEditable([
          { id: Number(row.fromId), label: 'Исходная запись' },
          { id: Number(row.toId), label: 'Целевая запись' },
        ], viewer, 'Связь');
        const links = await deleteLink(linkId, viewer);
        return { ok: true, removedLinkIds: [linkId], links };
      }

      if (sourceId === undefined || targetId === undefined) {
        throw new InvalidToolArgs('Укажите linkId либо оба поля sourceId и targetId');
      }
      if (sourceId === targetId) {
        throw new InvalidToolArgs('Поля "sourceId" и "targetId" не могут совпадать');
      }

      await assertLinkEndpointsEditable([
        { id: sourceId, label: 'Исходная запись' },
        { id: targetId, label: 'Целевая запись' },
      ], viewer);

      const existing = await listLinks(sourceId, viewer);
      const matches = existing.filter(
        (l) => l.id > 0 && l.fromId === sourceId && l.toId === targetId && (kind === undefined || (l.kind as string) === kind),
      );
      if (matches.length === 0) throw NOT_FOUND('Связь');

      let links = existing;
      const removedLinkIds: number[] = [];
      for (const m of matches) {
        links = await deleteLink(m.id, viewer);
        removedLinkIds.push(m.id);
      }
      return { ok: true, removedLinkIds, links };
    },
  },
  {
    name: 'list_links',
    description:
      'Список связей записи (явные связи record_links и производные — проект, родитель, контрагент) с учётом прав видимости.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id записи' },
      },
      required: ['recordId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const record = await getRecord(recordId, viewer);
      if (!record) throw NOT_FOUND('Запись');
      const links = await listLinks(recordId, viewer);
      return { recordId, links, count: links.length };
    },
  },
  {
    // Результат задачи без кода (GitLab #360): макет, документ, запись встречи.
    // Инструмент только добавляет ссылку: список целиком агент не присылает,
    // поэтому не может стереть файлы и ссылки, добавленные людьми.
    name: 'add_task_result',
    description:
      'Добавить задаче ссылку на результат работы, когда результат не код: макет, документ, таблица, запись встречи. '
      + 'Только http и https. Существующие результаты не трогает; повтор той же ссылки ничего не меняет. '
      + 'Файл-результат прикладывается в карточке задачи. Требует право редактирования задачи.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id задачи' },
        url: { type: 'string', maxLength: 2000, description: 'Ссылка на результат (http или https)' },
        title: { type: 'string', maxLength: 200, description: 'Подпись ссылки; без неё показывается адрес' },
      },
      required: ['recordId', 'url'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const recordId = requireId(obj, 'recordId');
      const url = normalizeTaskResultUrl(requireString(obj, 'url'));
      if (!url) throw new InvalidToolArgs('Поле "url" — ссылка http или https, не длиннее 2000 знаков');
      const title = optionalString(obj, 'title');

      await assertLinkEndpointEditable(recordId, 'Задача', viewer);
      const record = await getRecord(recordId, viewer);
      if (!record) throw NOT_FOUND('Задача');
      if (record.objectTypeKey !== 'task') throw new InvalidToolArgs('Результат добавляется только задаче');

      const current = normalizeTaskResults((record.data as Record<string, unknown> | null)?.results);
      if (current.some((r) => r.kind === 'link' && r.url === url)) {
        return { ok: true, added: false, recordId, results: current };
      }
      if (current.length >= TASK_RESULTS_MAX) {
        throw new InvalidToolArgs(t('У задачи уже {v0} результатов — больше не добавить', { v0: TASK_RESULTS_MAX }));
      }
      const results = normalizeTaskResults([...current, { kind: 'link', url, title }]);
      await updateRecordWithoutResult(recordId, recordUpdateSchema.parse({ data: { results } }), viewer.userId);
      return { ok: true, added: true, recordId, results };
    },
  },
];
