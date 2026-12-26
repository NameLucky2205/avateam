import { describe, expect, it } from 'vitest';
import { canonicalTeamerpGitReferences, canonicalTeamerpGitUrl, type GitCanonicalConfig } from './teamerp-links';

const base = 'https://git.example.com/org/product';
const config: GitCanonicalConfig = {
  target: base,
  legacy: [
    { host: 'git.example.com', prefix: '/legacy-user/product' },
    { host: 'old-git.example.com', prefix: '/old-group/product' },
    { host: 'github.com', prefix: '/example-org/example-product', github: true },
  ],
};

describe('переписывание старых Git-ссылок', () => {
  it.each([
    ['https://git.example.com/legacy-user/product/-/commit/abc123', '/-/commit/abc123'],
    ['https://old-git.example.com/old-group/product/-/blob/abc123/a.ts#L14', '/-/blob/abc123/a.ts#L14'],
    ['https://github.com/example-org/example-product/commit/abc123', '/-/commit/abc123'],
    ['https://github.com/example-org/example-product/blob/abc123/a.ts?plain=1#L14', '/-/blob/abc123/a.ts?plain=1#L14'],
  ])('сохраняет хеш и координаты: %s', (old, tail) => {
    expect(canonicalTeamerpGitUrl(old, config)).toBe(base + tail);
  });

  it.each([
    'https://github.com/example-org/example-product/pull/12',
    'https://git.example.com/legacy-user/another/-/commit/abc123',
    'https://git.example.com/legacy-user/product-copy/-/commit/abc123',
    'https://user:password@old-git.example.com/old-group/product/-/commit/abc123',
    'javascript:alert(1)',
    `${base}/-/commit/abc123`,
  ])('не меняет чужой или уже правильный адрес: %s', (url) => {
    expect(canonicalTeamerpGitUrl(url, config)).toBe(url);
  });

  it('не меняет русский текст, оформление и SHA исторического комментария', () => {
    const raw = 'Исправлено — [abc123](https://git.example.com/legacy-user/product/-/commit/abc123) · проверено';
    expect(canonicalTeamerpGitReferences(raw, config)).toBe(`Исправлено — [abc123](${base}/-/commit/abc123) · проверено`);
  });

  it('без явной конфигурации оставляет ссылки без изменений', () => {
    const raw = 'https://old-git.example.com/old-group/product/-/commit/abc123';
    expect(canonicalTeamerpGitUrl(raw, null)).toBe(raw);
    expect(canonicalTeamerpGitReferences(`См. ${raw}`, null)).toBe(`См. ${raw}`);
  });
});
