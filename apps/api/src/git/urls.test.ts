// Ссылки на код строятся из настройки репозитория, а не хранятся (GitLab #163,
// #167). Здесь — разбор вставленного адреса и сборка адреса обратно.
import { describe, expect, it } from 'vitest';
import { buildGitUrl, isSha, parseGitUrl, sameCommit, normalizeBaseUrl } from './urls.js';

const AVATEAM = { provider: 'gitlab' as const, baseUrl: 'https://git.example.com', projectPath: 'avateam/avateam' };

describe('parseGitUrl', () => {
  it('коммит GitLab, в том числе во вложенной группе', () => {
    expect(parseGitUrl('https://git.example.com/avateam/avateam/-/commit/37a297d9d3d551679b130f24e825f16991ae5aae'))
      .toEqual({ ...AVATEAM, kind: 'commit', ref: '37a297d9d3d551679b130f24e825f16991ae5aae' });
    expect(parseGitUrl('https://gitlab.example.test/acme/portal/portal_frontend/-/commit/abcdef1?view=parallel#x'))
      .toMatchObject({ provider: 'gitlab', projectPath: 'acme/portal/portal_frontend', kind: 'commit', ref: 'abcdef1' });
  });

  it('коммит GitHub и GitVerse — без «/-/»', () => {
    expect(parseGitUrl('https://github.com/example-org/example-product/commit/70beb66f4c'))
      .toEqual({ provider: 'github', baseUrl: 'https://github.com', projectPath: 'example-org/example-product', kind: 'commit', ref: '70beb66f4c' });
    expect(parseGitUrl('https://gitverse.ru/org/demo_saas_frontend/commit/d0d7267'))
      .toMatchObject({ provider: 'gitverse', projectPath: 'org/demo_saas_frontend', kind: 'commit' });
  });

  it('MR GitLab и PR GitHub', () => {
    expect(parseGitUrl('https://git.example.com/avateam/avateam/-/merge_requests/5'))
      .toEqual({ ...AVATEAM, kind: 'mr', ref: '5' });
    expect(parseGitUrl('https://github.com/a/b/pull/12')).toMatchObject({ kind: 'mr', ref: '12' });
  });

  it('хост приводится к нижнему регистру, лишний слеш не мешает', () => {
    expect(parseGitUrl('https://Git.Example.com/avateam/avateam/-/commit/abcdef12/')?.baseUrl).toBe('https://git.example.com');
  });

  it('не ссылка на коммит/MR — null', () => {
    expect(parseGitUrl('https://git.example.com/avateam/avateam/-/issues/5')).toBeNull();
    expect(parseGitUrl('https://example.com/')).toBeNull();
    expect(parseGitUrl('javascript:alert(1)')).toBeNull();
    expect(parseGitUrl('не адрес')).toBeNull();
    expect(parseGitUrl('https://git.x/a/b/-/commit/%E0%A4%A')).toBeNull(); // битая %-последовательность — не 500
  });
});

describe('buildGitUrl', () => {
  it('GitLab: коммит, MR, ветка, пайплайн', () => {
    expect(buildGitUrl(AVATEAM, 'commit', '37a297d9d3'))
      .toBe('https://git.example.com/avateam/avateam/-/commit/37a297d9d3');
    expect(buildGitUrl(AVATEAM, 'mr', '5')).toBe('https://git.example.com/avateam/avateam/-/merge_requests/5');
    expect(buildGitUrl(AVATEAM, 'branch', 'feature/AVA-1 x')).toBe('https://git.example.com/avateam/avateam/-/tree/feature/AVA-1%20x');
    expect(buildGitUrl(AVATEAM, 'pipeline', '42')).toBe('https://git.example.com/avateam/avateam/-/pipelines/42');
  });

  it('GitHub: свои пути', () => {
    const gh = { provider: 'github' as const, baseUrl: 'https://github.com', projectPath: 'a/b' };
    expect(buildGitUrl(gh, 'commit', 'abc1234')).toBe('https://github.com/a/b/commit/abc1234');
    expect(buildGitUrl(gh, 'mr', '3')).toBe('https://github.com/a/b/pull/3');
  });

  it('смена адреса сервера в настройке меняет ссылку', () => {
    expect(buildGitUrl({ ...AVATEAM, baseUrl: 'https://code.example.org' }, 'commit', 'abc1234'))
      .toBe('https://code.example.org/avateam/avateam/-/commit/abc1234');
  });
});

describe('sameCommit / isSha', () => {
  it('короткий и полный хеш — один коммит, если короткий не короче 7', () => {
    expect(sameCommit('9ef7d92', '9ef7d92e7c')).toBe(true);
    expect(sameCommit('9EF7D92E7C', '9ef7d92')).toBe(true);
    expect(sameCommit('9ef7d9', '9ef7d92e7c')).toBe(false);
    expect(sameCommit('9ef7d93', '9ef7d92e7c')).toBe(false);
  });
  it('isSha: 7–40 шестнадцатеричных', () => {
    expect(isSha('abcdef1')).toBe(true);
    expect(isSha('abcdef')).toBe(false);
    expect(isSha('zzzzzzz')).toBe(false);
  });
});

describe('normalizeBaseUrl', () => {
  it('схема и хост, без пути и слеша', () => {
    expect(normalizeBaseUrl('https://Git.Example.com/')).toBe('https://git.example.com');
    expect(normalizeBaseUrl('ftp://x')).toBeNull();
    expect(normalizeBaseUrl('https://x.ru/path')).toBeNull();
  });
});
