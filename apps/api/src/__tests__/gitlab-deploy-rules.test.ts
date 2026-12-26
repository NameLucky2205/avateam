// Стадия выкладки (GitLab #165): без базы.
import { describe, expect, it } from 'vitest';
import { stageOf } from '../git/deployments.js';
import { deploymentSha } from '../integrations/gitlab-deploy.js';

describe('stageOf', () => {
  it('production — prod, staging/testing — test, остальное — имя окружения', () => {
    expect(stageOf('production', '')).toBe('prod');
    expect(stageOf('erp', 'production')).toBe('prod');
    expect(stageOf('test', '')).toBe('test');
    expect(stageOf('review/x', 'staging')).toBe('test');
    expect(stageOf('demo', 'development')).toBe('demo');
  });
});

describe('deploymentSha', () => {
  const full = 'a'.repeat(40);
  it('поле sha, иначе хвост commit_url, иначе short_sha', () => {
    expect(deploymentSha({ object_kind: 'deployment', sha: full })).toBe(full);
    expect(deploymentSha({ object_kind: 'deployment', commit_url: `https://git/x/-/commit/${full}` })).toBe(full);
    expect(deploymentSha({ object_kind: 'deployment', short_sha: 'abcdef12' })).toBe('abcdef12');
    expect(deploymentSha({ object_kind: 'deployment' })).toBeNull();
  });
});
