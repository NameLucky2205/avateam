import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fsHooks = vi.hoisted(() => ({
  failNextWrite: null as null | { partialBytes?: number; error: NodeJS.ErrnoException },
  failNextRename: null as null | NodeJS.ErrnoException,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (!fsHooks.failNextWrite) return handle;
      const spec = fsHooks.failNextWrite;
      fsHooks.failNextWrite = null;
      const origWriteFile = handle.writeFile.bind(handle);
      return Object.assign(handle, {
        writeFile: async (data: Parameters<typeof handle.writeFile>[0], ..._rest: unknown[]) => {
          if (spec.partialBytes && Buffer.isBuffer(data)) {
            await origWriteFile(data.subarray(0, spec.partialBytes));
          }
          throw spec.error;
        },
      });
    }),
    rename: vi.fn(async (...args: Parameters<typeof actual.rename>) => {
      if (fsHooks.failNextRename) {
        const err = fsHooks.failNextRename;
        fsHooks.failNextRename = null;
        throw err;
      }
      return actual.rename(...args);
    }),
  };
});

async function loadStorage(root: string) {
  vi.stubEnv('FILES_DIR', root);
  vi.resetModules();
  return import('./storage.js');
}

const tempRoots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'storage-atomic-'));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  fsHooks.failNextWrite = null;
  fsHooks.failNextRename = null;
  vi.unstubAllEnvs();
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('storage.ts: атомарная запись и защита от битых файлов (#712)', () => {
  it('прерванная запись (ENOSPC) удаляет временный файл и не оставляет битый файл в итоговом пути; повторная загрузка сохраняет целое содержимое', async () => {
    const root = await makeRoot();
    const storage = await loadStorage(root);
    const payload = Buffer.from('полное содержимое договора — 1234567890');
    const sha = createHash('sha256').update(payload).digest('hex');
    const key = path.join(sha.slice(0, 2), sha.slice(2, 4), sha);
    const targetDir = path.join(root, sha.slice(0, 2), sha.slice(2, 4));

    const enospc = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }) as NodeJS.ErrnoException;
    fsHooks.failNextWrite = { partialBytes: 8, error: enospc };

    await expect(storage.putFile(payload)).rejects.toMatchObject({ code: 'ENOSPC' });

    // Итогового файла нет, временных .tmp файлов тоже не осталось.
    expect(await storage.exists(key)).toBe(false);
    expect(await readdir(targetDir)).toEqual([]);

    // Повторная загрузка после освобождения места сохраняет целые байты.
    const stored = await storage.putFile(payload);
    expect(stored).toEqual({ storageKey: key, sha256: sha, size: payload.length });
    expect(await storage.readStored(stored.storageKey)).toEqual(payload);
    expect(await readdir(targetDir)).toEqual([sha]);
  });

  it('ошибка rename удаляет временный файл и не создаёт файл в итоговом пути', async () => {
    const root = await makeRoot();
    const storage = await loadStorage(root);
    const payload = Buffer.from('данные для проверки ошибки rename');
    const sha = createHash('sha256').update(payload).digest('hex');
    const key = path.join(sha.slice(0, 2), sha.slice(2, 4), sha);
    const targetDir = path.join(root, sha.slice(0, 2), sha.slice(2, 4));

    fsHooks.failNextRename = Object.assign(new Error('i/o error'), { code: 'EIO' }) as NodeJS.ErrnoException;
    await expect(storage.putFile(payload)).rejects.toMatchObject({ code: 'EIO' });

    expect(await storage.exists(key)).toBe(false);
    expect(await readdir(targetDir)).toEqual([]);
  });

  it('перезаписывает уже лежащий на диске обрезанный или повреждённый файл вместо переиспользования', async () => {
    const root = await makeRoot();
    const storage = await loadStorage(root);
    const payload = Buffer.from('оригинальный файл без повреждений');
    const sha = createHash('sha256').update(payload).digest('hex');
    const key = path.join(sha.slice(0, 2), sha.slice(2, 4), sha);
    const abs = storage.absolutePath(key);
    await mkdir(path.dirname(abs), { recursive: true });

    // Случай 1: обрезанный файл меньшего размера.
    await writeFile(abs, payload.subarray(0, 5));
    const fixed1 = await storage.putFile(payload);
    expect(fixed1.size).toBe(payload.length);
    expect(await readFile(abs)).toEqual(payload);

    // Случай 2: повреждённый файл того же размера (другие байты / нули).
    await writeFile(abs, Buffer.alloc(payload.length, 0));
    const fixed2 = await storage.putFile(payload);
    expect(fixed2.size).toBe(payload.length);
    expect(await readFile(abs)).toEqual(payload);
  });

  it('параллельная запись одинаковых байтов завершается успешно без битых или лишних файлов', async () => {
    const root = await makeRoot();
    const storage = await loadStorage(root);
    const payload = Buffer.from('конкурентная загрузка файла '.repeat(500));
    const sha = createHash('sha256').update(payload).digest('hex');
    const targetDir = path.join(root, sha.slice(0, 2), sha.slice(2, 4));

    const results = await Promise.all([
      storage.putFile(payload),
      storage.putFile(payload),
      storage.putFile(payload),
    ]);

    expect(results.every((r) => r.sha256 === sha && r.size === payload.length)).toBe(true);
    expect(await storage.readStored(results[0]!.storageKey)).toEqual(payload);
    expect(await readdir(targetDir)).toEqual([sha]);
  });

  it('putVersionFile при ошибке записи не оставляет недописанных или временных файлов', async () => {
    const root = await makeRoot();
    const storage = await loadStorage(root);
    const payload = Buffer.from('версия документа');
    const sha = createHash('sha256').update(payload).digest('hex');
    const versionsDir = path.join(root, 'versions', sha.slice(0, 2));

    const enospc = Object.assign(new Error('no space'), { code: 'ENOSPC' }) as NodeJS.ErrnoException;
    fsHooks.failNextWrite = { partialBytes: 4, error: enospc };
    await expect(storage.putVersionFile(payload)).rejects.toMatchObject({ code: 'ENOSPC' });

    expect(await readdir(versionsDir)).toEqual([]);
  });

  it('absolutePath отклоняет выход за пределы хранилища, абсолютные пути и нулевой байт', async () => {
    const root = await makeRoot();
    const storage = await loadStorage(root);

    expect(() => storage.absolutePath('../secret')).toThrow('Недопустимый путь файла');
    expect(() => storage.absolutePath('/etc/passwd')).toThrow('Недопустимый путь файла');
    expect(() => storage.absolutePath('')).toThrow('Недопустимый путь файла');
    expect(() => storage.absolutePath('.')).toThrow('Недопустимый путь файла');
    expect(() => storage.absolutePath('aa/bb/file\0.txt')).toThrow('Недопустимый путь файла');
  });

  it('putFile не переиспользует символическую ссылку в пути кэша, а заменяет её обычным файлом (L-5)', async () => {
    const root = await makeRoot();
    const externalDir = await makeRoot();
    const storage = await loadStorage(root);
    const payload = Buffer.from('содержимое для проверки symlink-кэша');
    const sha = createHash('sha256').update(payload).digest('hex');
    const key = path.join(sha.slice(0, 2), sha.slice(2, 4), sha);
    const abs = storage.absolutePath(key);

    const externalTarget = path.join(externalDir, 'external.bin');
    await writeFile(externalTarget, payload);
    await mkdir(path.dirname(abs), { recursive: true });
    await symlink(externalTarget, abs);
    expect((await lstat(abs)).isSymbolicLink()).toBe(true);

    const stored = await storage.putFile(payload);
    expect(stored).toEqual({ storageKey: key, sha256: sha, size: payload.length });
    const st = await lstat(abs);
    expect(st.isSymbolicLink()).toBe(false);
    expect(st.isFile()).toBe(true);

    // Изменение внешнего файла не влияет на сохранённый объект в хранилище.
    await writeFile(externalTarget, Buffer.from('изменено извне'));
    expect(await storage.readStored(stored.storageKey)).toEqual(payload);
  });
});
