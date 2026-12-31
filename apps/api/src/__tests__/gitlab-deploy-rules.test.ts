// Стадия выкладки (GitLab #165, #529): без базы.
import { describe, expect, it } from 'vitest';
import { isTestDeploySql, stageOf } from '../git/deployments.js';
import { deploymentSha } from '../integrations/gitlab-deploy.js';

/** Эквивалент SQL-условия isTestDeploySql для проверки согласованности с stageOf. */
function evalTestSql(environment: string | null, tier: string | null): boolean {
  const t = (tier ?? '').toLowerCase();
  const e = (environment ?? '').toLowerCase();
  const isProd = t === 'production' || e === 'production' || e === 'prod';
  const isTest = ['staging', 'testing'].includes(t) || ['test', 'testing', 'staging', 'stage'].includes(e);
  return !isProd && isTest;
}

describe('stageOf и isTestDeploySql (#165, #529)', () => {
  it('production — prod, staging/testing — test, остальное — имя окружения', () => {
    expect(stageOf('production', '')).toBe('prod');
    expect(stageOf('erp', 'production')).toBe('prod');
    expect(stageOf('test', '')).toBe('test');
    expect(stageOf('review/x', 'staging')).toBe('test');
    expect(stageOf('demo', 'development')).toBe('demo');
  });

  it('isTestDeploySql совпадает с stageOf(...) === "test" на всех сочетаниях окружения и tier', () => {
    const sql = isTestDeploySql('d');
    expect(sql).toContain("lower(COALESCE(d.tier, '')) IN ('production')");
    expect(sql).toContain("lower(COALESCE(d.environment, '')) IN ('production', 'prod')");
    expect(sql).toContain("lower(COALESCE(d.tier, '')) IN ('staging', 'testing')");
    expect(sql).toContain("lower(COALESCE(d.environment, '')) IN ('test', 'testing', 'staging', 'stage')");
    expect(isTestDeploySql('git_deployments')).toContain('git_deployments.environment');

    const cases: Array<[string, string, boolean]> = [
      ['staging', 'staging', true],
      ['test', '', true],
      ['TEST', 'other', true],
      ['stage', 'development', true],
      ['testing', '', true],
      ['review/pr-12', 'staging', true],
      ['review/pr-12', 'testing', true],
      ['prod', 'staging', false],
      ['production', 'testing', false],
      ['test', 'production', false],
      ['staging', 'production', false],
      ['production', 'production', false],
      ['demo', 'development', false],
      ['preview-42', 'other', false],
    ];
    for (const [env, tier, expected] of cases) {
      expect(stageOf(env, tier) === 'test', `stageOf(${env}, ${tier})`).toBe(expected);
      expect(evalTestSql(env, tier), `evalTestSql(${env}, ${tier})`).toBe(expected);
    }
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
