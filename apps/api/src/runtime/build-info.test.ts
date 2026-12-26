import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseBuildInfo, readBuildInfo } from './build-info.js';

const SHA = '67ab629d0123456789abcdef0123456789abcdef';

describe('сведения о сборке для /api/health (#271)', () => {
  it('берёт коммит и время сборки из файла CI', () => {
    expect(parseBuildInfo(JSON.stringify({ commit: SHA, builtAt: '2026-11-10T03:15:00Z' })))
      .toEqual({ commit: SHA, builtAt: '2026-11-10T03:15:00Z' });
  });

  it('без файла и при мусоре — null, а не чужие значения', () => {
    expect(parseBuildInfo(null)).toEqual({ commit: null, builtAt: null });
    expect(parseBuildInfo('{не json')).toEqual({ commit: null, builtAt: null });
    expect(parseBuildInfo(JSON.stringify({ commit: '67ab629d', builtAt: 'вчера' }))).toEqual({ commit: null, builtAt: null });
    expect(parseBuildInfo(JSON.stringify({ commit: `${SHA}<script>` }))).toEqual({ commit: null, builtAt: null });
  });

  it('читает build-info.json из корня дерева', () => {
    const dir = mkdtempSync(join(tmpdir(), 'build-info-'));
    expect(readBuildInfo(pathToFileURL(`${dir}/`))).toEqual({ commit: null, builtAt: null });
    writeFileSync(join(dir, 'build-info.json'), JSON.stringify({ commit: SHA, builtAt: '2026-11-10T03:15:00Z' }));
    expect(readBuildInfo(pathToFileURL(`${dir}/`)).commit).toBe(SHA);
  });
});
