import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Уборка файлов на живой базе: ссылка из ДРУГОГО аккаунта удерживает файл.
 *
 * Было: dropUnreferenced искал ссылки под RLS текущего аккаунта, а хранилище
 * общее по sha256 содержимого — одинаковый файл у двух аккаунтов один, и
 * удаление у первого стирало файл второго. Хранилище здесь — временный каталог.
 */
const FILES_DIR = mkdtempSync(path.join(tmpdir(), 'avateam-gc-'));
process.env.FILES_DIR = FILES_DIR;

const { bypassQuery } = await import('../src/db.js');
const { putFile, exists } = await import('../src/files/storage.js');
const { dropUnreferenced } = await import('../src/files/gc.js');

const SLOW = { timeout: 60000 };
const MARK = `GC-${Date.now()}`;

describe('уборка файлов между аккаунтами', () => {
  it('файл, на который ссылается другой аккаунт, не удаляется; без ссылок — удаляется', SLOW, async () => {
    const stored = await putFile(Buffer.from(`${MARK} общий договор`, 'utf8'));
    const other = Number((await bypassQuery(`INSERT INTO accounts (name) VALUES ($1) RETURNING id`, [`${MARK}-acc`])).rows[0].id);
    const type = Number((await bypassQuery(
      `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,$2,'task') RETURNING id`, [other, `${MARK}_type`]
    )).rows[0].id);
    const record = Number((await bypassQuery(
      `INSERT INTO records (account_id, object_type_id, title) VALUES ($1,$2,$3) RETURNING id`, [other, type, `${MARK} запись`]
    )).rows[0].id);
    await bypassQuery(
      `INSERT INTO record_attachments (account_id, record_id, filename, storage_key, sha256, source)
       VALUES ($1,$2,'договор.pdf',$3,$4,'upload')`,
      [other, record, stored.storageKey, stored.sha256]
    );

    // Уборка идёт из основного аккаунта тестов: чужую строку он под RLS не видит.
    await expect(dropUnreferenced([stored.storageKey])).resolves.toBe(0);
    expect(await exists(stored.storageKey)).toBe(true);

    await bypassQuery('DELETE FROM record_attachments WHERE record_id=$1', [record]);
    await expect(dropUnreferenced([stored.storageKey])).resolves.toBe(1);
    expect(await exists(stored.storageKey)).toBe(false);
  });
});

afterAll(async () => {
  try {
    const acc = (await bypassQuery(`SELECT id FROM accounts WHERE name = $1`, [`${MARK}-acc`])).rows[0]?.id;
    if (acc != null) {
      await bypassQuery('DELETE FROM records WHERE account_id=$1', [acc]);
      await bypassQuery('DELETE FROM object_types WHERE account_id=$1', [acc]);
      await bypassQuery('DELETE FROM accounts WHERE id=$1', [acc]);
    }
  } catch { /* уборка не должна ронять прогон */ }
  rmSync(FILES_DIR, { recursive: true, force: true });
});
