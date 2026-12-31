// GitLab #91. Назначенное обращение ведут его исполнители и owner/admin.
// Перенос на доске и пакетная смена статуса должны применять то же правило.
//
// server.ts при импорте поднимает сервер, поэтому маршруты здесь проверяются
// по исходнику: проверка обязана стоять в обработчике ДО действия. Само
// правило проверено на базе — test/ticket-rights.test.ts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SERVER = readFileSync(fileURLToPath(new URL('../server.ts', import.meta.url)), 'utf8');
const BOARDS_ROUTES = readFileSync(fileURLToPath(new URL('../routes/boards-routes.ts', import.meta.url)), 'utf8');
const RECORDS_ROUTES = readFileSync(fileURLToPath(new URL('../routes/records-routes.ts', import.meta.url)), 'utf8');
const RECORD_EXTRAS_ROUTES = readFileSync(fileURLToPath(new URL('../routes/record-extras-routes.ts', import.meta.url)), 'utf8');
const TRASH = readFileSync(fileURLToPath(new URL('../records/trash.ts', import.meta.url)), 'utf8');
const BOTS_ROUTES = readFileSync(fileURLToPath(new URL('../channels/bots/routes.ts', import.meta.url)), 'utf8');
const TOOLS = readFileSync(fileURLToPath(new URL('../mcp/tools.ts', import.meta.url)), 'utf8');

/** Текст от начала маркера до первого вхождения конца после него. */
function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  expect(from, `не найден «${start}»`).toBeGreaterThan(-1);
  const to = source.indexOf(end, from + start.length);
  expect(to, `не найден «${end}» после «${start}»`).toBeGreaterThan(from);
  return source.slice(from, to + end.length);
}

/** Проверка прав стоит раньше действия. */
function guardedBefore(block: string, action: string): boolean {
  const guard = block.indexOf('assertMayHandleTicket(');
  const act = block.indexOf(action);
  return guard > -1 && act > -1 && guard < act;
}

describe('обход правила обращений закрыт (GitLab #91)', () => {
  it('ответ клиенту и смена статуса в карточке проверяют назначения до действия', () => {
    const reply = between(BOTS_ROUTES, "channelBotsRouter.post('/records/:id/client-reply'", '}));');
    expect(guardedBefore(reply, 'replyToClient(')).toBe(true);
    const status = between(RECORDS_ROUTES, "recordsRouter.post('/records/:id/status'", '}));');
    expect(guardedBefore(status, 'setStatusClosingChildren(')).toBe(true);
  });

  it('POST /api/boards/move — перенос карточки проверяет, кто ведёт обращение', () => {
    expect(SERVER).toContain("app.use('/api', boardsRouter)");
    const handler = between(BOARDS_ROUTES, "boardsRouter.post('/boards/move'", '}));');
    expect(guardedBefore(handler, 'moveOnBoard(')).toBe(true);
    // Правило задач (assertMayChangeTask) остаётся на месте — это стык с правами задач.
    expect(handler).toContain('assertMayChangeTask(');
  });

  it('POST /api/records/batch — пакетная смена статуса проверяет каждую запись', () => {
    expect(SERVER).toContain("app.use('/api', recordsRouter)");
    // Строка пакета проходит через statusOne (c7-rights: повтор строк с
    // открытыми подзадачами) — проверка обязана стоять в ней до единого
    // транзакционного перехода setStatusClosingChildren (#604).
    const statusOne = between(RECORDS_ROUTES, 'const statusOne = async', '\n  };');
    expect(guardedBefore(statusOne, 'setStatusClosingChildren(st.id')).toBe(true);
    expect(statusOne).not.toContain('setStatus(st.id');
    expect(statusOne).toContain('assertMayChangeTask(');
    const statusLoop = between(RECORDS_ROUTES, 'for (const st of input.status', "results.push({ op: 'status', ok: true");
    expect(statusLoop).toContain('statusOne(st)');
  });

  it('MCP take_in_work не переводит в работу обращение, которое ведёт другой', () => {
    const tool = between(TOOLS, "name: 'take_in_work'", "statusTo = 'in_progress';");
    expect(guardedBefore(tool, "setStatus(recordId, 'in_progress'")).toBe(true);
  });

  it('все остальные мутации обращения (assignees, batch update, page, patch, move, delete) тоже проверяют assertMayHandleTicket', () => {
    const addAss = between(RECORD_EXTRAS_ROUTES, "recordExtrasRouter.post('/records/:id/assignees'", '}));');
    expect(guardedBefore(addAss, 'addAssignee(')).toBe(true);
    const remAss = between(RECORD_EXTRAS_ROUTES, "recordExtrasRouter.delete('/records/:id/assignees/:userId'", '}));');
    expect(guardedBefore(remAss, 'removeAssignee(')).toBe(true);
    const batchUpdate = between(RECORDS_ROUTES, 'for (const u of input.update', "results.push({ op: 'update', ok: true");
    expect(guardedBefore(batchUpdate, 'updateRecordWithoutResult(')).toBe(true);
    const pagePut = between(RECORDS_ROUTES, "recordsRouter.put('/records/:id/page'", '}));');
    expect(guardedBefore(pagePut, 'saveRecordPage(')).toBe(true);
    const patch = between(RECORDS_ROUTES, "recordsRouter.patch('/records/:id'", '}));');
    expect(guardedBefore(patch, 'updateRecordWithoutResult(')).toBe(true);
    const move = between(RECORDS_ROUTES, "recordsRouter.post('/records/:id/move'", '}));');
    expect(guardedBefore(move, 'moveRecord(')).toBe(true);
    const del = between(TRASH, 'async function deleteRecordInPermissionContext', 'UPDATE records SET deleted_at = now()');
    expect(guardedBefore(del, 'await tx(')).toBe(true);
    const restore = between(TRASH, 'async function restoreRecordInPermissionContext', 'UPDATE records SET deleted_at = NULL');
    expect(guardedBefore(restore, 'await tx(')).toBe(true);
  });
});
