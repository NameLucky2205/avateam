import { describe, expect, it } from 'vitest';
import { projectRepositories, type ProjectLink } from './project-links.js';

const link: ProjectLink = {
  baseUrl: 'https://git.example.test', projectPath: 'group/repo',
  provider: 'gitlab', kind: 'commit', ref: 'aabbccddeeff',
};

describe('репозитории проекта', () => {
  it('строит адреса в исходных репозиториях и сохраняет порядок последних событий', () => {
    const mr = { ...link, kind: 'mr', ref: '7' } as const;
    const second = { ...link, provider: 'github', baseUrl: 'https://github.com' } as const;
    const result = projectRepositories([link, mr, second]);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      name: 'group/repo', url: 'https://git.example.test/group/repo',
      latest: [
        { kind: 'commit', ref: 'aabbccddeeff', url: 'https://git.example.test/group/repo/-/commit/aabbccddeeff' },
        { kind: 'mr', ref: '7', url: 'https://git.example.test/group/repo/-/merge_requests/7' },
      ],
    });
    expect(result[1]?.latest[0]?.url).toBe('https://github.com/group/repo/commit/aabbccddeeff');
  });

  it('не показывает непригодные ссылки и недопустимые адреса', () => {
    expect(projectRepositories([
      { ...link, projectPath: 'group/../x' }, { ...link, projectPath: 'group//x' },
      { ...link, baseUrl: 'https://name:secret@host.test' }, { ...link, baseUrl: 'file:///path' },
      { ...link, ref: 'short' }, { ...link, kind: 'mr', ref: 'bad' },
    ])).toEqual([]);
  });
});
