import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { digestDaysSchema } from '../notification-policy.js';
import { routingRuleSchema, routingSettingsSchema } from '../helpdesk/routing-rules.js';
import { parseTaskTemplate } from '../task-template-rules.js';
import { EXTERNAL_ARRAY_ISSUE_CAP } from './bounded-array.js';

function unreadItems(length: number) {
  let reads = 0;
  const values = new Proxy(Array(length).fill(null), {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return { values, reads: () => reads };
}

describe('ноябрьские HTTP-схемы: прежние пределы, ранний отказ', () => {
  it('дни сводки сохраняют нормализацию и минимум, overflow не читает элементы', () => {
    expect(digestDaysSchema.parse([7, 1, 7])).toEqual([1, 7]);
    expect(digestDaysSchema.safeParse([]).success).toBe(false);
    const extra = unreadItems(8);
    const result = digestDaysSchema.safeParse(extra.values);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toHaveLength(1);
    expect(extra.reads()).toBe(0);
  });

  it.each([
    ['clientIds', 100], ['keywords', 30], ['operatorIds', 100],
  ] as const)('правило маршрутизации %s отвергает max+1 до элементов', (field, max) => {
    const extra = unreadItems(max + 1);
    const result = routingRuleSchema.safeParse({ id: 'test', name: 'Test', [field]: extra.values });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toHaveLength(1);
    expect(extra.reads()).toBe(0);
  });

  it('настройки маршрутизации ограничивают внешний и вложенный массивы', () => {
    expect(routingSettingsSchema.parse({}).rules).toEqual([]);
    for (const [field, length] of [['rules', 101], ['operatorSkills', 1001]] as const) {
      const extra = unreadItems(length);
      const result = routingSettingsSchema.safeParse({ [field]: extra.values });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues).toHaveLength(1);
      expect(extra.reads()).toBe(0);
    }
    const extra = unreadItems(31);
    const result = routingSettingsSchema.safeParse({ operatorSkills: [{ userId: 1, skills: extra.values }] });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toHaveLength(1);
    expect(extra.reads()).toBe(0);
    const invalid = routingSettingsSchema.safeParse({ rules: Array(20).fill({}) });
    expect(invalid.success).toBe(false);
    if (!invalid.success) expect(invalid.error.issues.length).toBeLessThanOrEqual(EXTERNAL_ARRAY_ISSUE_CAP + 1);
  });

  it('огромные children не попадают в очередь preflight шаблона', () => {
    const extra = unreadItems(900_000);
    expect(() => parseTaskTemplate({ title: 'Test', children: extra.values })).toThrow('children: не больше 30');
    expect(extra.reads()).toBe(0);
  });

  it('checklist шаблона отвергается до чтения элементов', () => {
    const extra = unreadItems(101);
    expect(() => parseTaskTemplate({ title: 'Test', checklist: extra.values })).toThrow();
    expect(extra.reads()).toBe(0);
    expect(parseTaskTemplate({ title: ' Test ', checklist: [' Item '] })).toMatchObject({ title: 'Test', checklist: ['Item'], children: [] });
  });

  it('актуальные routes сохраняют гейты и используют boundedArray', () => {
    const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    const permissions = source('../permission-roles.ts');
    const quality = source('../data-quality-routes.ts');
    const tasks = source('../task-settings-routes.ts');
    const mcp = source('../mcp/routes.ts');
    expect(permissions).toContain('rules: boundedArray(ruleSchema, 1000)');
    expect(permissions).toContain("permissionRolesRouter.use(['/permission-roles', '/permission-role-users', '/permission-audit'], requirePermissionAdministration)");
    expect(quality).toContain('boundedArray(z.number().int().positive(), 200, { min: 1 })');
    expect(quality).toContain("dataQualityRouter.use('/data-quality', requirePermissionAdministration)");
    expect(tasks).toContain('boundedArray(z.number().int().positive(), 50, { min: 1 }).optional()');
    expect(mcp).toContain('allowedTools:boundedArray(z.string(), 200).optional()');
    expect(mcp).toContain("mcpRouter.post('/mcp/keys', requireAuth");
  });
});
