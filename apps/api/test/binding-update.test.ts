import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import {
  createBinding, updateBinding, listBindings, resolveBinding, deleteBinding,
} from '../src/email/bindings.js';
import { createTestTask } from './task-fixture.js';

/**
 * Правка email-привязки.
 *
 * Привязки настраивались только через API: создать и удалить было можно,
 * поменять — нет. Экран настроек без правки бесполезен: чтобы добавить
 * отправителя в белый список, пришлось бы удалять привязку и заводить заново.
 */
const MARK = `BUPD-${Date.now()}`;
const ADDRESS = `${MARK}-inbox@example.com`.toLowerCase();
const OTHER = `${MARK}-second@example.com`.toLowerCase();

let recordA: number;
let recordB: number;
let bindingId: number;

async function catchErr(p: Promise<unknown>): Promise<{ status?: number } | undefined> {
  try { await p; return undefined; } catch (e) { return e as { status?: number }; }
}

beforeAll(async () => {
  recordA = (await createTestTask(`${MARK}-первая`) as { id: number }).id;
  recordB = (await createTestTask(`${MARK}-вторая`) as { id: number }).id;
  bindingId = (await createBinding({
    targetType: 'record', targetId: recordA, address: ADDRESS,
    config: { allowedSenders: ['svoi@example.com'] },
  })).id;
});

afterAll(async () => {
  await deleteBinding(bindingId).catch(() => undefined);
  await pool.query(`DELETE FROM email_bindings WHERE address LIKE $1 || '%'`, [MARK.toLowerCase()]);
  for (const id of [recordA, recordB]) {
    await pool.query('DELETE FROM record_actions WHERE record_id = $1', [id]);
    await pool.query('DELETE FROM records WHERE id = $1', [id]);
  }
});

describe('правка привязки', () => {
  it('в списке видно название целевой записи, а не голый номер', async () => {
    const mine = (await listBindings()).find((b) => b.id === bindingId);
    expect(mine?.targetTitle).toBe(`${MARK}-первая`);
  });

  it('белый список пополняется без пересоздания привязки', async () => {
    await updateBinding(bindingId, {
      config: { allowedSenders: ['svoi@example.com', 'kollega@example.com'] },
    });

    expect(await resolveBinding(ADDRESS, 'kollega@example.com')).toMatchObject({ recordId: recordA });
    expect(await resolveBinding(ADDRESS, 'chuzhoi@example.com')).toBeNull();
  });

  it('config заменяется целиком, а не сливается', async () => {
    // Иначе непонятно, снял человек галочку или просто не прислал её.
    await updateBinding(bindingId, { config: { createCommentsFromBody: true } });

    const bound = await resolveBinding(ADDRESS, 'kto-ugodno@example.com');
    expect(bound).toMatchObject({ asComment: true }); // список отправителей снят
  });

  it('цель переносится на другую запись', async () => {
    await updateBinding(bindingId, { targetId: recordB });
    expect(await resolveBinding(ADDRESS, 'kto@example.com')).toMatchObject({ recordId: recordB });
  });

  it('чужая запись целью не становится', async () => {
    const err = await catchErr(updateBinding(bindingId, { targetId: 2_000_000_000 }));
    expect(err?.status).toBe(404);
  });

  it('занятый адрес не отдаётся второй привязке', async () => {
    const second = await createBinding({ targetType: 'record', targetId: recordA, address: OTHER });
    const err = await catchErr(updateBinding(second.id, { address: ADDRESS }));
    expect(err?.status).toBe(409);
    await deleteBinding(second.id);
  });

  it('выключенная привязка писем не принимает', async () => {
    await updateBinding(bindingId, { isActive: false });
    expect(await resolveBinding(ADDRESS, 'kto@example.com')).toBeNull();

    await updateBinding(bindingId, { isActive: true });
    expect(await resolveBinding(ADDRESS, 'kto@example.com')).not.toBeNull();
  });

  it('пустая правка ничего не ломает', async () => {
    const before = (await listBindings()).find((b) => b.id === bindingId);
    const after = await updateBinding(bindingId, {});
    expect(after.address).toBe(before?.address);
    expect(after.config).toEqual(before?.config);
  });
});
