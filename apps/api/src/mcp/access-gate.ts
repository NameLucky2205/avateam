import { runWithAccount } from '../db.js';
import { resolveMcpAccess } from './access-policy.js';
import { isClassified, MCP_DATA_CATEGORIES, toolCategories } from './data-categories.js';
import { keyAllowsTool } from './key-policy.js';

/** Один и тот же верхний предел для каталога, выпуска, правки и каждого вызова. */
export async function availableMcpTools(acc: number, userId: number): Promise<Set<string>> {
  const access = await runWithAccount(acc, () => resolveMcpAccess(acc, userId));
  const blocked = new Set(access.blockedCategories);
  if (!access.enabled || [...blocked].some(c => !MCP_DATA_CATEGORIES.some(k => k === c))) {
    return new Set();
  }
  return new Set(access.allowedTools.filter(name =>
    isClassified(name) && !toolCategories(name).some(category => blocked.has(category))));
}

export async function requireMcpTools(acc: number, userId: number, requested: string[] = []) {
  const available = await availableMcpTools(acc, userId);
  if (!available.size || requested.some(name => !available.has(name))) {
    throw Object.assign(new Error('Организация ограничила доступ к MCP или выбранным инструментам. Обратитесь к администратору.'), { status: 403 });
  }
  return available;
}

/** Старые ключи без списка сохраняют исходные исключения для почты и журнала посещений. */
export async function effectiveKeyTools(acc: number, userId: number, granted: string[] | null) {
  const available = await availableMcpTools(acc, userId);
  if (!available.size) return null;
  return [...available].filter(name => keyAllowsTool(granted, name));
}
