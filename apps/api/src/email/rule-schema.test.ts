import { describe, expect, it } from 'vitest';
import { MATCH_TYPES, RULE_FOLDERS } from './rules.js';
import { ruleSchema, RULE_PRIORITY_MAX } from './rule-schema.js';

// Интерфейс почты обязан принимать те же правила, что MCP (mail_create_rule):
// иначе правило, которое завёл агент, человек не может ни повторить, ни поправить.

describe('схема правила почты (HTTP) — те же поля, что у MCP', () => {
  it('домен отправителя → архив + «Рассылки»: правило вида тех, что завёл агент', () => {
    const parsed = ruleSchema.parse({ matchType: 'from_domain', pattern: ' promo.example ', category: 'newsletter', folder: 'archive' });
    expect(parsed).toMatchObject({
      matchType: 'from_domain', pattern: 'promo.example', category: 'newsletter', folder: 'archive',
      applyToExisting: false, overrideManual: false,
    });
  });

  it('все условия MCP: адрес, домен, тема, получатель, List-Id', () => {
    for (const matchType of MATCH_TYPES) {
      expect(ruleSchema.parse({ matchType, pattern: 'weekly.promo.example', markRead: true }).matchType).toBe(matchType);
    }
    expect(MATCH_TYPES).toEqual(['from_email', 'from_domain', 'subject', 'to_email', 'list_id']);
  });

  it('все действия и настройки: папка, «прочитано», порядок, стоп, выключение, ящик', () => {
    for (const folder of RULE_FOLDERS) {
      expect(ruleSchema.parse({ matchType: 'list_id', pattern: 'weekly', folder }).folder).toBe(folder);
    }
    const full = ruleSchema.parse({
      matchType: 'to_email', pattern: 'sales@company.example', labelId: 7, folder: 'spam', markRead: true,
      priority: 10, stopProcessing: true, enabled: false, imapAccountId: 42,
    });
    expect(full).toMatchObject({
      labelId: 7, folder: 'spam', markRead: true, priority: 10, stopProcessing: true, enabled: false, imapAccountId: 42,
    });
    expect(ruleSchema.parse({ matchType: 'subject', pattern: 'счёт', category: 'service', imapAccountId: null }).imapAccountId).toBeNull();
  });

  it('старая форма (условие и полка) по-прежнему проходит и не задаёт лишнего', () => {
    const parsed = ruleSchema.parse({ matchType: 'from_email', pattern: 'boss@corp.example', category: 'personal', applyToExisting: true });
    expect(parsed.applyToExisting).toBe(true);
    // Не переданные поля остаются undefined: правка их не трогает (rules.ts).
    for (const key of ['folder', 'markRead', 'priority', 'stopProcessing', 'enabled', 'imapAccountId'] as const) {
      expect(parsed[key]).toBeUndefined();
    }
  });

  it('границы — те же, что у MCP', () => {
    const base = { matchType: 'subject', category: 'service' };
    expect(ruleSchema.safeParse({ ...base, pattern: 'x' }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...base, pattern: 'x'.repeat(201) }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...base, pattern: 'xx', priority: -1 }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...base, pattern: 'xx', priority: RULE_PRIORITY_MAX + 1 }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...base, pattern: 'xx', priority: 1.5 }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...base, pattern: 'xx', priority: RULE_PRIORITY_MAX }).success).toBe(true);
    expect(ruleSchema.safeParse({ ...base, pattern: 'xx', folder: 'outbox' }).success).toBe(false);
    expect(ruleSchema.safeParse({ ...base, pattern: 'xx', matchType: 'body' }).success).toBe(false);
  });

  it('две полки сразу — отказ', () => {
    const result = ruleSchema.safeParse({ matchType: 'subject', pattern: 'xx', category: 'service', labelId: 3 });
    expect(result.success).toBe(false);
    expect(result.success ? '' : result.error.issues[0]?.message).toBe('Выберите одну полку для правила');
  });
});
