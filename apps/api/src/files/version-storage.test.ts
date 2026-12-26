import { expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

it('удаление одинаковых байтов другого вложения не удаляет новую версию до её фиксации', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'version-storage-'));
  vi.stubEnv('FILES_DIR', root);
  try {
    vi.resetModules();
    const storage = await import('./storage.js');
    expect(storage.filesRoot()).toBe(root);
    const bytes = Buffer.from('тестовый документ');
    const original = await storage.putFile(bytes);
    const first = await storage.putVersionFile(bytes);
    const second = await storage.putVersionFile(bytes);
    expect(new Set([original.storageKey, first.storageKey, second.storageKey]).size).toBe(3);
    expect(first.sha256).toBe(original.sha256);
    await storage.removeFile(original.storageKey);
    await storage.removeFile(first.storageKey);
    expect(await storage.readStored(second.storageKey)).toEqual(bytes);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
