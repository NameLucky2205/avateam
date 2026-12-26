import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';
import { InvalidToolArgs } from './args.js';
import {
  canonicalRequestHash,
  extractIdempotencyKey,
  isEffectiveDryRun,
  purgeExpiredIdempotencyKeys,
  runWithIdempotency,
  toolSupportsDryRun,
  withIdempotencySchema,
} from './idempotency.js';

describe('canonicalRequestHash', () => {
  it('не зависит от порядка ключей объектов и игнорирует undefined', () => {
    const a = canonicalRequestHash({ b: 2, a: { y: 1, x: [3, 4], z: undefined } });
    const b = canonicalRequestHash({ a: { x: [3, 4], y: 1 }, b: 2 });
    expect(a).toBe(b);
    expect(a).not.toBe(canonicalRequestHash({ a: { x: [4, 3], y: 1 }, b: 2 }));
  });
});

describe('extractIdempotencyKey', () => {
  it('извлекает idempotencyKey и не мутирует исходный объект', () => {
    const raw = { recordId: 10, points: 5, idempotencyKey: '  req-123  ', dry_run: true };
    const res = extractIdempotencyKey(raw, 'header-ignored');
    expect(res).toEqual({
      key: 'req-123',
      cleanArgs: { recordId: 10, points: 5, dry_run: true },
    });
    expect(raw).toHaveProperty('idempotencyKey', '  req-123  ');
  });

  it('поддерживает idempotency_key и заголовок Idempotency-Key', () => {
    expect(extractIdempotencyKey({ recordId: 1, idempotency_key: 'k-snake' })).toMatchObject({
      key: 'k-snake',
      cleanArgs: { recordId: 1 },
    });
    expect(extractIdempotencyKey({ recordId: 1 }, 'k-header')).toMatchObject({
      key: 'k-header',
      cleanArgs: { recordId: 1 },
    });
  });

  it('отклоняет пустой, нестроковый или слишком длинный ключ', () => {
    expect(() => extractIdempotencyKey({ idempotencyKey: '   ' })).toThrow(InvalidToolArgs);
    expect(() => extractIdempotencyKey({ idempotencyKey: 123 })).toThrow(InvalidToolArgs);
    expect(() => extractIdempotencyKey({ idempotencyKey: 'x'.repeat(201) })).toThrow(InvalidToolArgs);
  });
});

describe('isEffectiveDryRun и toolSupportsDryRun', () => {
  it('не даёт обойти идемпотентность флагом dry_run на инструментах без dry_run и игнорирует camelCase dryRun', () => {
    expect(toolSupportsDryRun({ type: 'object', properties: { dry_run: { type: 'boolean' } } })).toBe(true);
    expect(toolSupportsDryRun({ type: 'object', properties: { title: { type: 'string' } } })).toBe(false);

    // Инструмент без dry_run никогда не считается пробным прогоном.
    expect(isEffectiveDryRun('create_record', { title: 'X', dry_run: true }, false)).toBe(false);
    // camelCase dryRun не поддерживается обработчиками — не обходит идемпотентность и не снимает default dry_run.
    expect(isEffectiveDryRun('set_status', { recordId: 1, statusKey: 'done', dryRun: true }, true)).toBe(false);
    expect(isEffectiveDryRun('close_sprint', { boardId: 1, sprintId: 2, dryRun: false }, true)).toBe(true);
    // Реальные snake_case случаи работают точно.
    expect(isEffectiveDryRun('close_sprint', { boardId: 1, sprintId: 2 }, true)).toBe(true);
    expect(isEffectiveDryRun('bulk_set_estimate', { recordIds: [1], points: 3 }, true)).toBe(true);
    expect(isEffectiveDryRun('close_sprint', { boardId: 1, sprintId: 2, dry_run: false }, true)).toBe(false);
    expect(isEffectiveDryRun('set_status', { recordId: 1, statusKey: 'done' }, true)).toBe(false);
    expect(isEffectiveDryRun('set_status', { recordId: 1, statusKey: 'done', dry_run: true }, true)).toBe(true);
  });
});

describe('runWithIdempotency', () => {
  function makeMockDb(responses: Array<{ rowCount?: number; rows?: unknown[]; reject?: Error }>) {
    const query = vi.fn();
    for (const r of responses) {
      if (r.reject) query.mockRejectedValueOnce(r.reject);
      else query.mockResolvedValueOnce({ rowCount: r.rowCount ?? (r.rows?.length ?? 0), rows: r.rows ?? [] });
    }
    return { db: { query } as unknown as Db, query };
  }

  it('не обращается к БД без ключа, при readOnly или dry_run', async () => {
    const { db, query } = makeMockDb([]);
    const exec = vi.fn().mockResolvedValue({ ok: true });

    await expect(runWithIdempotency({
      acc: 1, userId: 7, toolName: 'set_estimate', key: null, cleanArgs: { a: 1 },
      isDryRun: false, readOnly: false, db, execute: exec,
    })).resolves.toEqual({ output: { ok: true }, replayed: false });

    await expect(runWithIdempotency({
      acc: 1, userId: 7, toolName: 'get_backlog', key: 'k1', cleanArgs: { a: 1 },
      isDryRun: false, readOnly: true, db, execute: exec,
    })).resolves.toEqual({ output: { ok: true }, replayed: false });

    await expect(runWithIdempotency({
      acc: 1, userId: 7, toolName: 'close_sprint', key: 'k1', cleanArgs: { a: 1 },
      isDryRun: true, readOnly: false, db, execute: exec,
    })).resolves.toEqual({ output: { ok: true }, replayed: false });

    expect(query).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledTimes(3);
  });

  it('сохраняет результат нового ключа и возвращает replayed=false', async () => {
    const { db, query } = makeMockDb([
      { rowCount: 0 },
      { rowCount: 1, rows: [{ status: 'pending' }] },
      { rowCount: 1 },
    ]);
    const exec = vi.fn().mockResolvedValue({ id: 55 });

    const res = await runWithIdempotency({
      acc: 1, userId: 7, toolName: 'create_record', key: 'req-1', cleanArgs: { title: 'Test' },
      isDryRun: false, readOnly: false, db, execute: exec,
    });
    expect(res).toEqual({ output: { id: 55 }, replayed: false });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('при повторе с тем же ключом и аргументами отдаёт кэш без повторного запуска', async () => {
    const args = { b: 2, a: 1 };
    const hash = canonicalRequestHash({ a: 1, b: 2 });
    const { db } = makeMockDb([
      { rowCount: 0 },
      { rowCount: 0, rows: [] },
      { rows: [{ requestHash: hash, status: 'completed', responseJson: { id: 55 } }] },
    ]);
    const exec = vi.fn();

    const res = await runWithIdempotency({
      acc: 1, userId: 7, toolName: 'create_record', key: 'req-1', cleanArgs: args,
      isDryRun: false, readOnly: false, db, execute: exec,
    });
    expect(res).toEqual({ output: { id: 55 }, replayed: true });
    expect(exec).not.toHaveBeenCalled();
  });

  it('не отдаёт ответ другого ключа или прежней роли того же пользователя', async () => {
    const args = { title: 'Same' };
    const requestHash = canonicalRequestHash({ scope: '42:admin', args });
    for (const accessScope of ['42:member','43:admin']) {
      const { db } = makeMockDb([
        { rowCount: 0 }, { rowCount: 0, rows: [] },
        { rows: [{ requestHash, status: 'completed', responseJson: { id: 1 } }] },
      ]);
      const execute = vi.fn();
      await expect(runWithIdempotency({
        acc: 1, userId: 7, toolName: 'create_record', key: 'req-1', accessScope, cleanArgs: args,
        isDryRun: false, readOnly: false, db, execute,
      })).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it('отклоняет тот же ключ с другими аргументами с кодом 409 idempotency_conflict', async () => {
    const { db } = makeMockDb([
      { rowCount: 0 },
      { rowCount: 0, rows: [] },
      { rows: [{ requestHash: canonicalRequestHash({ title: 'Other' }), status: 'completed', responseJson: { id: 1 } }] },
    ]);
    const exec = vi.fn();

    await expect(runWithIdempotency({
      acc: 1, userId: 7, toolName: 'create_record', key: 'req-1', cleanArgs: { title: 'New' },
      isDryRun: false, readOnly: false, db, execute: exec,
    })).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
    expect(exec).not.toHaveBeenCalled();
  });

  it('возвращает 409 idempotency_in_progress для параллельно идущего вызова', async () => {
    const args = { title: 'Same' };
    const { db } = makeMockDb([
      { rowCount: 0 },
      { rowCount: 0, rows: [] },
      { rows: [{ requestHash: canonicalRequestHash(args), status: 'pending', responseJson: null }] },
    ]);
    await expect(runWithIdempotency({
      acc: 1, userId: 7, toolName: 'create_record', key: 'req-1', cleanArgs: args,
      isDryRun: false, readOnly: false, db, execute: vi.fn(),
    })).rejects.toMatchObject({ status: 409, code: 'idempotency_in_progress' });
  });

  it('снимает pending-блокировку при ошибке обработчика, чтобы повтор мог пройти', async () => {
    const { db, query } = makeMockDb([
      { rowCount: 0 },
      { rowCount: 1, rows: [{ status: 'pending' }] },
      { rowCount: 1 },
    ]);
    const exec = vi.fn().mockRejectedValue(new Error('DB boom'));

    await expect(runWithIdempotency({
      acc: 1, userId: 7, toolName: 'create_record', key: 'req-fail', cleanArgs: { title: 'X' },
      isDryRun: false, readOnly: false, db, execute: exec,
    })).rejects.toThrow('DB boom');
    expect(query).toHaveBeenCalledTimes(3);
    expect(String(query.mock.calls[2]?.[0])).toContain("status = 'pending'");
  });

  it('не удаляет pending-блокировку и возвращает результат, если сбой произошёл при UPDATE после успешного execute', async () => {
    const { db, query } = makeMockDb([
      { rowCount: 0 },
      { rowCount: 1, rows: [{ status: 'pending' }] },
      { reject: new Error('transient pg error') },
    ]);
    const exec = vi.fn().mockResolvedValue({ id: 99 });

    const res = await runWithIdempotency({
      acc: 1, userId: 7, toolName: 'create_record', key: 'req-persist-fail', cleanArgs: { title: 'Y' },
      isDryRun: false, readOnly: false, db, execute: exec,
    });
    expect(res).toEqual({ output: { id: 99 }, replayed: false });
    expect(query).toHaveBeenCalledTimes(3);
  });
});

describe('purgeExpiredIdempotencyKeys', () => {
  it('удаляет протухшие ключи порциями до неполной пачки', async () => {
    const q = vi.fn()
      .mockResolvedValueOnce({ rowCount: 2, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    const removed = await purgeExpiredIdempotencyKeys(q as never, 2, 5);
    expect(removed).toBe(3);
    expect(q).toHaveBeenCalledTimes(2);
  });
});

describe('withIdempotencySchema', () => {
  it('добавляет idempotencyKey мутирующим схемам без мутации и не трогает readOnly', () => {
    const base = { type: 'object' as const, properties: { id: { type: 'integer' } }, additionalProperties: false };
    expect(withIdempotencySchema(base, true)).toBe(base);
    const enriched = withIdempotencySchema(base, false);
    expect(enriched).not.toBe(base);
    expect(base.properties).not.toHaveProperty('idempotencyKey');
    expect((enriched.properties as Record<string, unknown>)).toHaveProperty('idempotencyKey');
  });
});
