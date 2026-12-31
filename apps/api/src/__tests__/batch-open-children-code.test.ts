// GitLab #87, #119: пакетная смена статуса отвечала по строке только текстом,
// и список не мог отличить «у задачи открытые подзадачи» (можно спросить
// согласие и повторить) от любого другого отказа. server.ts при импорте
// поднимает сервер, поэтому маршрут проверяется по исходнику.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const RECORDS_ROUTES = readFileSync(fileURLToPath(new URL('../routes/records-routes.ts', import.meta.url)), 'utf8');

describe('пакетная смена статуса: код отказа из-за подзадач и возврата', () => {
  it('строка, которой отказано после повтора, несёт code open_children или return_reason_required', () => {
    const from = RECORDS_ROUTES.indexOf('for (const st of deferred)');
    expect(from).toBeGreaterThan(-1);
    const block = RECORDS_ROUTES.slice(from, RECORDS_ROUTES.indexOf('for (const delId of input.delete', from));
    expect(block).toContain('OPEN_CHILDREN_CODE');
    expect(block).toContain('RETURN_REASON_REQUIRED_CODE');
    expect(block).toMatch(/ok: false, id: st\.id, error: errMsg\(e\), \.\.\.code/);
  });

  it('обе ветки пакета (с closeChildren и без него) идут через единую транзакцию setStatusClosingChildren (#604)', () => {
    expect(RECORDS_ROUTES).toMatch(/await setStatusClosingChildren\(st\.id, st\.statusKey, viewer, \{\s*closeChildren: st\.closeChildren === true,\s*silent,\s*comment: st\.comment/);
    expect(RECORDS_ROUTES).not.toMatch(/await settleOpenChildren\(/);
    expect(RECORDS_ROUTES).toContain('comment: z.string().max(2000).optional()');
  });
});
