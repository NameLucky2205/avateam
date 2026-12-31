import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { ZodError } from 'zod';

const mocks = vi.hoisted(() => ({
  poolQuery: vi.fn(),
  txQuery: vi.fn(),
  runWithAccount: vi.fn(<T>(_acc: number, fn: () => T) => fn()),
  accountTimezone: vi.fn(async () => 'Europe/Moscow'),
  getObjectTypeByKey: vi.fn(),
  computeCalcForRecord: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  renameMailbox: vi.fn(),
  assertMayManageUser: vi.fn(),
}));

vi.mock('./db.js', () => ({
  pool: { query: mocks.poolQuery },
  tx: async <T>(fn: (c: { query: typeof mocks.txQuery }) => Promise<T>): Promise<T> => fn({ query: mocks.txQuery }),
  runWithAccount: mocks.runWithAccount,
  bypassQuery: vi.fn(),
}));
vi.mock('./metamodel.js', () => ({
  accountId: async () => 1,
  accountTimezone: mocks.accountTimezone,
  forgetTimezoneCache: vi.fn(),
  getObjectTypeByKey: mocks.getObjectTypeByKey,
}));
vi.mock('./calc.js', () => ({
  computeCalcForRecord: mocks.computeCalcForRecord,
}));
vi.mock('./users.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./users.js')>();
  return {
    ...actual,
    createUser: mocks.createUser,
    updateUser: mocks.updateUser,
    renameMailbox: mocks.renameMailbox,
    assertMayManageUser: mocks.assertMayManageUser,
  };
});

import { _activeRecomputeStateForTest, recomputeCalcForObjectType } from './calc-recompute.js';
import { adminRouter } from './admin.js';

const CALC_OT = {
  id: 10,
  key: 'deal',
  name: 'Сделки',
  base: 'record',
  status_set_id: null,
  statuses: [],
  fields: [
    { id: 1, key: 'price', name: 'Цена', type: 'number', options: {}, set_name: '', position: 1 },
    { id: 2, key: 'qty', name: 'Кол-во', type: 'number', options: {}, set_name: '', position: 2 },
    { id: 3, key: 'total', name: 'Итого', type: 'calc', options: { formula: 'price * qty', output: 'number' }, set_name: '', position: 3 },
  ],
};

describe('calc-recompute (#575): пакетный пересчёт вычисляемых полей', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getObjectTypeByKey.mockResolvedValue(CALC_OT);
    mocks.computeCalcForRecord.mockImplementation(async (_ot, data: Record<string, unknown>) => ({
      total: Number(data.price ?? 0) * Number(data.qty ?? 0),
    }));
  });

  it('пересчитывает существующие записи пакетами через keyset pagination и обновляет только изменившиеся', async () => {
    // 3 записи, batchSize=2: первый пакет [1, 2] (+ peek 3), второй пакет [3].
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }, { id: 3 }] })
      .mockResolvedValueOnce({ rows: [{ id: 3 }] });

    mocks.txQuery
      // Пакет 1: запись 1 нуждается в обновлении (total отсутствует), запись 2 уже актуальна (total=20).
      .mockResolvedValueOnce({
        rows: [
          { id: 1, data: { price: 10, qty: 3 } },
          { id: 2, data: { price: 5, qty: 4, total: 20 } },
        ],
      })
      .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE записи 1
      // Пакет 2: запись 3 имеет устаревшее значение (total=1 → 50).
      .mockResolvedValueOnce({
        rows: [{ id: 3, data: { price: 25, qty: 2, total: 1 } }],
      })
      .mockResolvedValueOnce({ rowCount: 1 }); // UPDATE записи 3

    const result = await recomputeCalcForObjectType('deal', { batchSize: 2, syncLimit: 10, continueInBackground: false });
    expect(result).toEqual({ processed: 3, updated: 2, pending: false });

    // Keyset курсор: 0 → 2.
    expect(mocks.poolQuery).toHaveBeenNthCalledWith(1, expect.stringContaining('AND id > $3'), [1, 10, 0, 3]);
    expect(mocks.poolQuery).toHaveBeenNthCalledWith(2, expect.stringContaining('AND id > $3'), [1, 10, 2, 3]);
    // FOR UPDATE per batch и только 2 UPDATE (запись 2 пропущена).
    expect(mocks.txQuery.mock.calls.filter(([sql]) => String(sql).includes('FOR UPDATE'))).toHaveLength(2);
    const updates = mocks.txQuery.mock.calls.filter(([sql]) => String(sql).startsWith('UPDATE records'));
    expect(updates).toHaveLength(2);
    expect(JSON.parse(String(updates[0]?.[1]?.[0]))).toEqual({ price: 10, qty: 3, total: 30 });
    expect(JSON.parse(String(updates[1]?.[1]?.[0]))).toEqual({ price: 25, qty: 2, total: 50 });
  });

  it('ограничивает синхронный пересчёт syncLimit и продолжает хвост в фоне через runWithAccount', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }, { id: 3 }] }) // sync batch (take=2, peek=3 → hasMore)
      .mockResolvedValueOnce({ rows: [{ id: 3 }] }); // background batch (id > 2)

    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 1, data: { price: 2, qty: 3 } }, { id: 2, data: { price: 4, qty: 5 } }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 3, data: { price: 7, qty: 2 } }] })
      .mockResolvedValueOnce({ rowCount: 1 });

    const result = await recomputeCalcForObjectType('deal', { batchSize: 2, syncLimit: 2, continueInBackground: true });
    expect(result).toEqual({ processed: 2, updated: 2, pending: true });

    // Ждём тик setImmediate для фонового продолжения.
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.runWithAccount).toHaveBeenCalledWith(1, expect.any(Function));
    const updates = mocks.txQuery.mock.calls.filter(([sql]) => String(sql).startsWith('UPDATE records'));
    expect(updates).toHaveLength(3);
    expect(JSON.parse(String(updates[2]?.[1]?.[0]))).toEqual({ price: 7, qty: 2, total: 14 });
  });

  it('ничего не делает, если у типа нет calc-полей с формулой', async () => {
    mocks.getObjectTypeByKey.mockResolvedValueOnce({ ...CALC_OT, fields: [CALC_OT.fields[0]] });
    const res = await recomputeCalcForObjectType('deal');
    expect(res).toEqual({ processed: 0, updated: 0, pending: false });
    expect(mocks.poolQuery).not.toHaveBeenCalled();
  });

  it('повторный запуск пересчёта отменяет устаревший фоновый хвост предыдущего поколения', async () => {
    // Первый вызов возвращает hasMore=true и планирует фоновый хвост через setImmediate.
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }] }) // вызов 1: sync (take=1, peek=2)
      .mockResolvedValueOnce({ rows: [{ id: 1 }] }); // вызов 2: sync (take=1, конец)
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 1, data: { price: 1, qty: 2 } }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 1, data: { price: 1, qty: 2 } }] })
      .mockResolvedValueOnce({ rowCount: 1 });

    const first = await recomputeCalcForObjectType('deal', { batchSize: 1, syncLimit: 1, continueInBackground: true });
    expect(first.pending).toBe(true);

    // Сразу запускаем второй пересчёт того же типа до выполнения setImmediate первого.
    const second = await recomputeCalcForObjectType('deal', { batchSize: 1, syncLimit: 5, continueInBackground: true });
    expect(second.pending).toBe(false);

    // После setImmediate фоновый хвост первого поколения должен тихо остановиться без лишних poolQuery.
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.poolQuery).toHaveBeenCalledTimes(2);
  });

  it('вычисляет accountTimezone один раз до tx() и передаёт { timeZone, now, db: c } в computeCalcForRecord (H4)', async () => {
    mocks.accountTimezone.mockResolvedValue('Asia/Yakutsk');
    mocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }] });
    mocks.txQuery
      .mockResolvedValueOnce({
        rows: [
          { id: 1, data: { price: 10, qty: 2 } },
          { id: 2, data: { price: 3, qty: 4 } },
        ],
      })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 1 });

    await recomputeCalcForObjectType('deal', { batchSize: 10, syncLimit: 10, continueInBackground: false });

    expect(mocks.accountTimezone).toHaveBeenCalledTimes(1);
    expect(mocks.computeCalcForRecord).toHaveBeenCalledTimes(2);
    const opts1 = mocks.computeCalcForRecord.mock.calls[0]?.[3] as { timeZone?: string; now?: Date; db?: { query: unknown } };
    const opts2 = mocks.computeCalcForRecord.mock.calls[1]?.[3] as { timeZone?: string; now?: Date; db?: { query: unknown } };
    expect(opts1.timeZone).toBe('Asia/Yakutsk');
    expect(opts1.now).toBeInstanceOf(Date);
    expect(opts1.now).toBe(opts2.now);
    expect(opts1.db?.query).toBe(mocks.txQuery);
  });

  it('сериализует и объединяет параллельные вызовы per (accountId, objectTypeKey) без конкуренции на tx (H4)', async () => {
    let releaseFirstBatch!: () => void;
    const firstBatchGate = new Promise<void>((resolve) => { releaseFirstBatch = resolve; });
    let activeTx = 0;
    let maxConcurrentTx = 0;

    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 1 }] }) // прогон 1
      .mockResolvedValueOnce({ rows: [{ id: 1 }] }); // объединённый прогон 2 (для вызовов 2 и 3)

    mocks.txQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) {
        activeTx += 1;
        maxConcurrentTx = Math.max(maxConcurrentTx, activeTx);
        if (mocks.txQuery.mock.calls.length === 1) {
          await firstBatchGate;
        }
        activeTx -= 1;
        return { rows: [{ id: 1, data: { price: 2, qty: 5 } }] };
      }
      return { rowCount: 1 };
    });

    const p1 = recomputeCalcForObjectType('deal', { continueInBackground: false });
    // Даём p1 войти в tx() первого пакета.
    await new Promise((r) => setTimeout(r, 10));
    // Запускаем два конкурирующих вызова пока p1 активен: они должны слиться в один отложенный прогон.
    const p2 = recomputeCalcForObjectType('deal', { continueInBackground: false });
    const p3 = recomputeCalcForObjectType('deal', { continueInBackground: false });

    releaseFirstBatch();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual({ processed: 1, updated: 1, pending: false });
    expect(r2).toEqual({ processed: 1, updated: 1, pending: false });
    expect(r3).toEqual(r2);
    expect(maxConcurrentTx).toBe(1);
    // Всего 2 прогона (p1 + один объединённый для p2 и p3), а не 3.
    expect(mocks.poolQuery).toHaveBeenCalledTimes(2);
    expect(_activeRecomputeStateForTest()).toEqual({ generations: 0, flights: 0 });
  });

  it('очищает activeGenerations и activeFlights при ошибке в синхронном processChunk (try/finally)', async () => {
    mocks.poolQuery.mockRejectedValueOnce(new Error('db boom'));
    await expect(recomputeCalcForObjectType('deal', { continueInBackground: false })).rejects.toThrow('db boom');
    expect(_activeRecomputeStateForTest()).toEqual({ generations: 0, flights: 0 });
  });
});

describe('adminRouter: пересчёт при POST/PATCH calc-поля (#575) и валидация пустого ящика (#683)', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = { userId: 1, accountId: 1, role: 'owner', login: 'owner', isStaff: true } as never;
    next();
  });
  app.use('/api', adminRouter);
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) { res.status(400).json({ error: err.issues[0]?.message ?? 'validation' }); return; }
    const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'err' });
  });

  let server: Server;
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getObjectTypeByKey.mockResolvedValue(CALC_OT);
    mocks.computeCalcForRecord.mockResolvedValue({ total: 100 });
  });

  it('POST /api/object-types/deal/fields для calc-поля запускает пересчёт существующих записей', async () => {
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 10, statusSetId: null }] }) // objectTypeId
      .mockResolvedValueOnce({ rows: [] }) // validateCalcField: other calc fields
      .mockResolvedValueOnce({ rows: [{ p: 3 }] }) // next position
      .mockResolvedValueOnce({ rows: [{ id: 3, key: 'total', name: 'Итого', type: 'calc', options: { formula: 'price * qty' }, position: 3 }] })
      .mockResolvedValueOnce({ rows: [{ id: 101 }] }); // calc-recompute IDs
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 101, data: { price: 10, qty: 10 } }] })
      .mockResolvedValueOnce({ rowCount: 1 });

    const res = await fetch(`${base}/api/object-types/deal/fields`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'total', name: 'Итого', type: 'calc', options: { formula: 'price * qty', output: 'number' } }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.recalculation).toEqual({ processed: 1, updated: 1, pending: false });
  });

  it('PATCH /api/fields/:id пересчитывает записи при смене формулы и не пересчитывает при смене только имени', async () => {
    // 1. Изменение формулы → пересчёт.
    mocks.poolQuery
      .mockResolvedValueOnce({
        rows: [{ objectTypeId: 10, key: 'total', type: 'calc', options: { formula: 'price * qty', output: 'number' }, objectTypeKey: 'deal' }],
      })
      .mockResolvedValueOnce({ rows: [] }) // validateCalcField
      .mockResolvedValueOnce({ rowCount: 1 }) // UPDATE fields
      .mockResolvedValueOnce({ rows: [{ id: 201 }] }); // calc-recompute IDs
    mocks.txQuery
      .mockResolvedValueOnce({ rows: [{ id: 201, data: { price: 10, qty: 10, total: 50 } }] })
      .mockResolvedValueOnce({ rowCount: 1 });

    const res = await fetch(`${base}/api/fields/3`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ options: { formula: 'price * qty * 2', output: 'number' } }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, recalculation: { processed: 1, updated: 1, pending: false } });

    // 2. Только переименование → пересчёт не запускается.
    vi.clearAllMocks();
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: 1 });
    const renameRes = await fetch(`${base}/api/fields/3`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Сумма итого' }),
    });
    expect(renameRes.status).toBe(200);
    expect(await renameRes.json()).toEqual({ ok: true });
    expect(mocks.getObjectTypeByKey).not.toHaveBeenCalled();
  });

  it('PATCH /api/admin/users/:id/mailbox отклоняет пустой или пробельный адрес с 400 (#683)', async () => {
    const res = await fetch(`${base}/api/admin/users/2/mailbox`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: '   ' }),
    });
    expect(res.status).toBe(400);
    expect(mocks.renameMailbox).not.toHaveBeenCalled();
  });

  it('POST /object-types/:key/fields и PATCH /fields/:id возвращают 201/200 с pending:true при сбое пересчёта (не 500)', async () => {
    // 1. POST calc-поля: INSERT прошёл, затем recompute падает → всё равно 201 + pending: true.
    mocks.poolQuery
      .mockResolvedValueOnce({ rows: [{ id: 10, statusSetId: null }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ p: 4 }] })
      .mockResolvedValueOnce({ rows: [{ id: 4, key: 'margin', name: 'Маржа', type: 'calc', options: { formula: 'price * 0.2' }, position: 4 }] })
      .mockRejectedValueOnce(new Error('recompute failed'));

    const postRes = await fetch(`${base}/api/object-types/deal/fields`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'margin', name: 'Маржа', type: 'calc', options: { formula: 'price * 0.2' } }),
    });
    expect(postRes.status).toBe(201);
    expect((await postRes.json()).recalculation).toEqual({ processed: 0, updated: 0, pending: true });

    // 2. PATCH calc-поля: UPDATE прошёл, затем recompute падает → всё равно 200 + pending: true.
    vi.clearAllMocks();
    mocks.getObjectTypeByKey.mockResolvedValue(CALC_OT);
    mocks.poolQuery
      .mockResolvedValueOnce({
        rows: [{ objectTypeId: 10, key: 'total', type: 'calc', options: { formula: 'price * qty' }, objectTypeKey: 'deal' }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockRejectedValueOnce(new Error('recompute failed'));

    const patchRes = await fetch(`${base}/api/fields/3`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ options: { formula: 'price * qty * 3' } }),
    });
    expect(patchRes.status).toBe(200);
    expect(await patchRes.json()).toEqual({ ok: true, recalculation: { processed: 0, updated: 0, pending: true } });
  });

  it('POST /object-types/:key/fields отклоняет запрещённые и невалидные ключи полей (L2)', async () => {
    for (const badKey of ['__proto__', 'constructor', 'prototype', 'bad-key', 'bad.key', 'a'.repeat(65)]) {
      mocks.poolQuery.mockResolvedValueOnce({ rows: [{ id: 10, statusSetId: null }] });
      const res = await fetch(`${base}/api/object-types/deal/fields`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: badKey, name: 'Поле', type: 'string' }),
      });
      expect(res.status).toBe(400);
    }
  });

  it('DELETE /fields/:id включает явный фильтр account_id (L4)', async () => {
    mocks.poolQuery.mockResolvedValueOnce({ rowCount: 1 });
    const res = await fetch(`${base}/api/fields/42`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    expect(mocks.poolQuery).toHaveBeenCalledWith(
      'DELETE FROM fields WHERE id=$1 AND account_id=$2',
      [42, 1],
    );
  });

  it('POST/PATCH /admin/users отклоняют поля длиннее max-лимитов (L2)', async () => {
    const tooLong = [
      { login: 'a'.repeat(121), password: 'valid-password-10', name: 'Иван' },
      { login: 'ivan', password: 'p'.repeat(257), name: 'Иван' },
      { login: 'ivan', password: 'valid-password-10', name: 'n'.repeat(121) },
      { login: 'ivan', password: 'valid-password-10', name: 'Иван', surname: 's'.repeat(121) },
      { login: 'ivan', password: 'valid-password-10', name: 'Иван', email: `${'e'.repeat(250)}@a.ru` },
    ];
    for (const body of tooLong) {
      const res = await fetch(`${base}/api/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
    expect(mocks.createUser).not.toHaveBeenCalled();

    for (const body of [
      { password: 'p'.repeat(257) },
      { name: 'n'.repeat(121) },
      { surname: 's'.repeat(121) },
      { email: `${'e'.repeat(250)}@a.ru` },
    ]) {
      const res = await fetch(`${base}/api/admin/users/5`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(400);
    }
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });
});
