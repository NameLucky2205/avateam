import { z } from 'zod';
import { changeAccountSetting } from './account-settings-audit.js';

export const COMPLETION_POLICY_KEY = 'tasks.completionPolicies';
export const completionPolicySchema = z.object({
  children: z.enum(['confirm', 'block', 'allow']),
  checklist: z.enum(['allow', 'block']),
});
export type CompletionPolicy = z.infer<typeof completionPolicySchema>;
export interface CompletionPolicies {
  types: Record<string, CompletionPolicy>;
  projects: Record<string, CompletionPolicy>;
}
interface PolicyDb {
  query(sql: string, params: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export const DEFAULT_COMPLETION_POLICY: CompletionPolicy = { children: 'confirm', checklist: 'allow' };

export function parseCompletionPolicies(raw: unknown): CompletionPolicies {
  const output: CompletionPolicies = {
    types: Object.create(null) as Record<string, CompletionPolicy>,
    projects: Object.create(null) as Record<string, CompletionPolicy>,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return output;
  for (const scope of ['types', 'projects'] as const) {
    const entries = (raw as Record<string, unknown>)[scope];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    for (const [key, value] of Object.entries(entries)) {
      const parsed = completionPolicySchema.safeParse(value);
      if (parsed.success && key !== '__proto__' && key !== 'constructor') output[scope][key] = parsed.data;
    }
  }
  return output;
}

export function effectiveCompletionPolicy(policies: CompletionPolicies, typeKey: string, projectId: number | null): CompletionPolicy {
  return (projectId != null ? policies.projects[String(projectId)] : undefined)
    ?? policies.types[typeKey] ?? DEFAULT_COMPLETION_POLICY;
}

export function openChecklistCount(data: unknown): number {
  if (!data || typeof data !== 'object') return 0;
  const checklist = (data as Record<string, unknown>).checklist;
  if (!Array.isArray(checklist)) return 0;
  return checklist.filter((item) => item && typeof item === 'object'
    && typeof item.text === 'string' && item.text.trim() && item.done !== true).length;
}

export async function loadCompletionPolicies(db: PolicyDb, accountId: number): Promise<CompletionPolicies> {
  const row = (await db.query('SELECT value FROM account_settings WHERE account_id=$1 AND key=$2',
    [accountId, COMPLETION_POLICY_KEY])).rows[0];
  return parseCompletionPolicies(row?.value);
}

export async function saveCompletionPolicy(
  accountId: number, scope: 'types' | 'projects', key: string, policy: CompletionPolicy | null,
): Promise<CompletionPolicies> {
  const patch = policy == null ? null : completionPolicySchema.parse(policy);
  return changeAccountSetting(accountId, COMPLETION_POLICY_KEY, (before) => {
    const next = parseCompletionPolicies(before);
    if (patch) next[scope][key] = patch;
    else delete next[scope][key];
    return next;
  });
}
