// GitLab #87, #119: пакетная смена статуса отвечала по строке только текстом,
// и список не мог отличить «у задачи открытые подзадачи» (можно спросить
// согласие и повторить) от любого другого отказа. server.ts при импорте
// поднимает сервер, поэтому маршрут проверяется по исходнику.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const RECORDS_ROUTES = readFileSync(fileURLToPath(new URL('../routes/records-routes.ts', import.meta.url)), 'utf8');

describe('пакетная смена статуса: код отказа из-за подзадач', () => {
  it('строка, которой отказано после повтора, несёт code open_children', () => {
    const from = RECORDS_ROUTES.indexOf('for (const st of deferred)');
    expect(from).toBeGreaterThan(-1);
    const block = RECORDS_ROUTES.slice(from, RECORDS_ROUTES.indexOf('for (const delId of input.delete', from));
    expect(block).toContain('OPEN_CHILDREN_CODE ? { code: OPEN_CHILDREN_CODE } : {}');
    expect(block).toMatch(/ok: false, id: st\.id, error: errMsg\(e\), \.\.\.code/);
  });

  it('согласие строки по-прежнему ведёт в закрытие вместе с подзадачами', () => {
    expect(RECORDS_ROUTES).toMatch(/if \(st\.closeChildren\) \{\s*await setStatusClosingChildren\(st\.id, st\.statusKey, viewer, \{\s*closeChildren: true/);
  });
});
