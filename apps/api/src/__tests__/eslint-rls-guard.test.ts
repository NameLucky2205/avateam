// Регрессионный тест ESLint-гарда RLS (GitLab #327):
// динамический import('../db.js') и идентификаторы bypassQuery/bypassConnect
// вне allowlist обязаны ломать lint, а обычный pool/runWithAccount — проходить чисто.
import path from 'node:path';
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const nonAllowlistedFile = path.join(repoRoot, 'apps/api/src/email/classify.ts');

describe('ESLint RLS guard (#327)', () => {
  const eslint = new ESLint({ cwd: repoRoot });

  // При первом разборе ESLint загружает конфигурацию и создаёт программу TS.
  // Стоимость этой подготовки не должна попадать в лимит первого из четырёх тестов.
  beforeAll(async () => {
    await eslint.lintText('export {};', { filePath: nonAllowlistedFile });
  }, 60_000);

  it('отклоняет динамический import("../db.js") с bypassQuery вне allowlist', async () => {
    const [result] = await eslint.lintText(
      `export async function bad() {\n  const { bypassQuery } = await import('../db.js');\n  return bypassQuery('SELECT 1');\n}\n`,
      { filePath: nonAllowlistedFile },
    );
    expect(result?.errorCount).toBeGreaterThan(0);
    expect(result?.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
  });

  it('отклоняет любой динамический import("../db.js") вне allowlist, даже без bypassQuery', async () => {
    const [result] = await eslint.lintText(
      `export async function bad() {\n  const db = await import('../db.js');\n  return db.pool.query('SELECT 1');\n}\n`,
      { filePath: nonAllowlistedFile },
    );
    expect(result?.errorCount).toBeGreaterThan(0);
    expect(result?.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
  });

  it('отклоняет bypassConnect вне allowlist', async () => {
    const [result] = await eslint.lintText(
      `export async function bad() {\n  const { bypassConnect } = await import('../db.js');\n  return bypassConnect();\n}\n`,
      { filePath: nonAllowlistedFile },
    );
    expect(result?.errorCount).toBeGreaterThan(0);
    expect(result?.messages.some((m) => m.ruleId === 'no-restricted-syntax')).toBe(true);
  });

  it('пропускает обычный статический import pool и runWithAccount', async () => {
    const [result] = await eslint.lintText(
      `import { pool, runWithAccount } from '../db.js';\nexport async function ok(acc: number) {\n  return runWithAccount(acc, () => pool.query('SELECT 1'));\n}\n`,
      { filePath: nonAllowlistedFile },
    );
    expect(result?.errorCount).toBe(0);
  });
});
