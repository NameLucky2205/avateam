// Схема правила почты для HTTP (POST/PATCH /api/mail/rules).
//
// Было: интерфейс принимал три условия (адрес, домен, тема) и одно действие —
// полку. MCP (mcp/mail-rule-tools.ts) при этом уже умел получателя и List-Id,
// папку, «прочитано», порядок, «дальше не проверять», выключение и привязку к
// ящику: агент заводил правила, которые человек в интерфейсе не мог ни
// повторить, ни поправить. Стало: HTTP принимает те же поля и те же границы,
// что MCP; хранение и применение у них и так общие (rules.ts).

import { z } from 'zod';
import { MATCH_TYPES, RULE_FOLDERS } from './rules.js';

/** Те же границы, что у MCP: mcp/mail-rule-tools.ts. */
export const RULE_PATTERN_MIN = 2;
export const RULE_PATTERN_MAX = 200;
export const RULE_PRIORITY_MAX = 10_000;
export const RULE_CATEGORIES = ['social', 'newsletter', 'service', 'personal'] as const;

export const ruleSchema = z.object({
  matchType: z.enum(MATCH_TYPES),
  pattern: z.string().trim().min(RULE_PATTERN_MIN).max(RULE_PATTERN_MAX),
  // Действия. Полка одна: встроенная или личная.
  category: z.enum(RULE_CATEGORIES).nullable().optional(),
  labelId: z.number().int().positive().nullable().optional(),
  folder: z.enum(RULE_FOLDERS).nullable().optional(),
  markRead: z.boolean().optional(),
  // Порядок и область. Не переданное поле при правке не меняется (rules.ts,
  // OPTIONAL_COLUMNS): старая форма знала только условие и полку.
  priority: z.number().int().min(0).max(RULE_PRIORITY_MAX).optional(),
  stopProcessing: z.boolean().optional(),
  enabled: z.boolean().optional(),
  /** Только для этого подключённого ящика; null — для всех (в MCP — mailboxId). */
  imapAccountId: z.number().int().positive().nullable().optional(),
  // Применение к уже полученным письмам.
  applyToExisting: z.boolean().default(false),
  existingAccount: z.union([z.number().int().positive(), z.literal('unassigned')]).nullable().optional(),
  existingFolder: z.enum(['inbox', 'sent', 'drafts', 'starred', 'archive', 'trash', 'outbox', 'spam']).nullable().optional(),
  overrideManual: z.boolean().default(false),
}).superRefine((rule, ctx) => {
  if (rule.category != null && rule.labelId != null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['labelId'], message: 'Выберите одну полку для правила' });
  }
});

export type RuleRequest = z.infer<typeof ruleSchema>;
