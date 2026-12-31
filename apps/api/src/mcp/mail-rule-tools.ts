// MCP-инструменты правил сортировки почты: список, создание, правка, удаление
// и применение к уже полученным письмам (с предпросмотром).
//
// Это те же правила, что в интерфейсе почты (email/rules.ts), и тот же приём
// IMAP применяет их к новым письмам: отдельной «агентской» раскладки нет.

import {
  applyRule, createRule, deleteRule, getRule, listRules, previewRule, updateRule,
  MATCH_TYPES, RULE_FOLDERS, type MailRule, type MailRuleInput, type RuleApplication,
} from '../email/rules.js';
import { resolveScope, type MailFolderKey } from '../email/model.js';
import { auditMailboxAccess } from '../email/mailbox-audit.js';
import { MAIL_CATEGORIES, DEFAULT_MAX_AFFECTED, MAX_AFFECTED, AGENT_FOLDERS } from '../email/agent-mail.js';
import {
  asObject, optionalBoolean, optionalEnum, optionalId, optionalLimit, optionalNumber, optionalString, requireId,
  InvalidToolArgs, NOT_FOUND, type McpTool,
} from './args.js';
import { t } from '@avateam/shared';

const PATTERN_MIN = 2;
const PATTERN_MAX = 200;
const PRIORITY_MAX = 10_000;

const RULE_PROPERTIES: Record<string, unknown> = {
  matchType: {
    type: 'string', enum: [...MATCH_TYPES],
    description: 'Условие: from_email — точный адрес отправителя, from_domain — домен с поддоменами, '
      + 'subject — слово в теме, to_email — адрес получателя (To/Cc), list_id — часть заголовка List-Id рассылки',
  },
  pattern: { type: 'string', minLength: PATTERN_MIN, maxLength: PATTERN_MAX, description: 'Образец, без учёта регистра' },
  category: { type: ['string', 'null'], enum: [...MAIL_CATEGORIES, null], description: 'Встроенная полка: social, newsletter (Рассылки), service (Уведомления), personal' },
  labelId: { type: ['integer', 'null'], minimum: 1, description: 'Личная полка (взаимоисключает category)' },
  folder: { type: ['string', 'null'], enum: [...RULE_FOLDERS, null], description: 'Переложить в папку: inbox, archive, spam, trash' },
  markRead: { type: 'boolean', description: 'Пометить прочитанным' },
  priority: { type: 'integer', minimum: 0, maximum: PRIORITY_MAX, description: 'Порядок: меньше — раньше (по умолчанию 100)' },
  stopProcessing: { type: 'boolean', description: 'После срабатывания следующие правила не проверять' },
  enabled: { type: 'boolean', description: 'false — правило хранится, но не срабатывает' },
  mailboxId: { type: ['integer', 'null'], minimum: 1, description: 'Только для этого подключённого ящика; null — для всех' },
};

/** Разобрать поля правила; undefined — поле не передано (при правке — не менять). */
function parseRuleFields(obj: Record<string, unknown>): Partial<MailRuleInput> {
  const out: Partial<MailRuleInput> = {};
  const matchType = optionalEnum(obj, 'matchType', MATCH_TYPES);
  if (matchType) out.matchType = matchType;
  const pattern = optionalString(obj, 'pattern');
  if (pattern !== undefined) {
    const p = pattern.trim();
    if (p.length < PATTERN_MIN || p.length > PATTERN_MAX) {
      throw new InvalidToolArgs(t('Поле "pattern" — от {v0} до {v1} символов', { v0: PATTERN_MIN, v1: PATTERN_MAX }));
    }
    out.pattern = p;
  }
  if (obj.category !== undefined) out.category = obj.category === null ? null : optionalEnum(obj, 'category', MAIL_CATEGORIES);
  if (obj.labelId !== undefined) out.labelId = obj.labelId === null ? null : optionalId(obj, 'labelId');
  if (obj.folder !== undefined) out.folder = obj.folder === null ? null : optionalEnum(obj, 'folder', RULE_FOLDERS);
  if (obj.mailboxId !== undefined) out.imapAccountId = obj.mailboxId === null ? null : optionalId(obj, 'mailboxId');
  const markRead = optionalBoolean(obj, 'markRead');
  if (markRead !== undefined) out.markRead = markRead;
  const stop = optionalBoolean(obj, 'stopProcessing');
  if (stop !== undefined) out.stopProcessing = stop;
  const enabled = optionalBoolean(obj, 'enabled');
  if (enabled !== undefined) out.enabled = enabled;
  const priority = optionalNumber(obj, 'priority');
  if (priority !== undefined) {
    if (!Number.isInteger(priority) || priority < 0 || priority > PRIORITY_MAX) {
      throw new InvalidToolArgs(t('Поле "priority" — целое от 0 до {v0}', { v0: PRIORITY_MAX }));
    }
    out.priority = priority;
  }
  return out;
}

/** Правило в ответе: ящик называем так же, как во входе (mailboxId). */
function ruleOut(r: MailRule): Record<string, unknown> {
  const { imapAccountId, ...rest } = r;
  return { ...rest, mailboxId: imapAccountId ?? null };
}

async function ownRule(userId: number, id: number): Promise<MailRule> {
  const rule = await getRule(userId, id);
  if (!rule) throw NOT_FOUND('Правило');
  return rule;
}

const listTool: McpTool = {
  name: 'mail_list_rules',
  description:
    'Правила сортировки почты владельца ключа в порядке срабатывания: условие (matchType, pattern), действия '
    + '(category/labelId — полка, folder — папка, markRead), priority, stopProcessing, enabled, mailboxId.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  handler: async (_args, viewer) => {
    const rules = await listRules(viewer.userId);
    return { total: rules.length, rules: rules.map(ruleOut) };
  },
};

const createTool: McpTool = {
  name: 'mail_create_rule',
  description:
    'Создать правило сортировки входящей почты. Нужны условие (matchType, pattern) и хотя бы одно действие: '
    + 'полка (category или labelId), папка (folder) или markRead. Срабатывает на новых письмах при приёме; '
    + 'к уже полученным — mail_apply_rule. То же условие в том же ящике обновляет существующее правило.',
  inputSchema: { type: 'object', properties: RULE_PROPERTIES, required: ['matchType', 'pattern'], additionalProperties: false },
  handler: async (args, viewer) => {
    const fields = parseRuleFields(asObject(args));
    if (!fields.matchType || !fields.pattern) throw new InvalidToolArgs('Поля "matchType" и "pattern" обязательны');
    const rule = await createRule(viewer.userId, fields as MailRuleInput);
    await auditMailboxAccess(viewer.userId, 'mail_agent_rule_created', { via: 'mcp', ruleId: rule.id });
    return ruleOut(rule);
  },
};

const updateTool: McpTool = {
  name: 'mail_update_rule',
  description:
    'Изменить правило сортировки по id: передайте только меняемые поля (остальные сохраняются). '
    + 'Выключить без удаления — enabled=false; снять полку или папку — null.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'integer', minimum: 1, description: 'id правила' }, ...RULE_PROPERTIES },
    required: ['id'],
    additionalProperties: false,
  },
  handler: async (args, viewer) => {
    const obj = asObject(args);
    const id = requireId(obj, 'id');
    const current = await ownRule(viewer.userId, id);
    const patch = parseRuleFields(obj);
    // Полка одна: новая встроенная снимает личную и наоборот.
    const shelf = patch.category != null ? { category: patch.category, labelId: null }
      : patch.labelId != null ? { category: null, labelId: patch.labelId }
        : { category: patch.category === null ? null : current.category, labelId: patch.labelId === null ? null : current.labelId ?? null };
    const input: MailRuleInput = {
      matchType: patch.matchType ?? current.matchType,
      pattern: patch.pattern ?? current.pattern,
      ...shelf,
      folder: patch.folder, markRead: patch.markRead, priority: patch.priority,
      stopProcessing: patch.stopProcessing, enabled: patch.enabled, imapAccountId: patch.imapAccountId,
    };
    const rule = await updateRuleChecked(viewer.userId, id, input);
    await auditMailboxAccess(viewer.userId, 'mail_agent_rule_updated', { via: 'mcp', ruleId: id });
    return ruleOut(rule);
  },
};

async function updateRuleChecked(userId: number, id: number, input: MailRuleInput): Promise<MailRule> {
  const rule = await updateRule(userId, id, input);
  if (!rule) throw NOT_FOUND('Правило');
  return rule;
}

const deleteTool: McpTool = {
  name: 'mail_delete_rule',
  description: 'Удалить правило сортировки по id. Уже разложенные письма остаются там, где лежат.',
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'integer', minimum: 1, description: 'id правила' } },
    required: ['id'],
    additionalProperties: false,
  },
  handler: async (args, viewer) => {
    const id = requireId(asObject(args), 'id');
    if (!(await deleteRule(viewer.userId, id))) throw NOT_FOUND('Правило');
    await auditMailboxAccess(viewer.userId, 'mail_agent_rule_deleted', { via: 'mcp', ruleId: id });
    return { ok: true, id };
  },
};

const applyTool: McpTool = {
  name: 'mail_apply_rule',
  description:
    'Применить правило к уже полученным входящим письмам. По умолчанию dry_run=true: ответ — сколько писем '
    + 'подходит (matched) и первые 20, ничего не меняется. С dry_run=false — применяет, если подходит не больше '
    + `max_affected (по умолчанию ${DEFAULT_MAX_AFFECTED}, не больше ${MAX_AFFECTED}). sourceFolder — где искать `
    + '(по умолчанию inbox; all — все папки), mailboxId — только этот ящик (по умолчанию — ящик правила или все). '
    + 'overrideManual — перекладывать и письма, которые человек разложил по полкам вручную.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'integer', minimum: 1, description: 'id правила' },
      sourceFolder: { type: 'string', enum: [...AGENT_FOLDERS, 'all'], description: 'Где искать письма' },
      mailboxId: { type: 'integer', minimum: 1, description: 'Только этот подключённый ящик' },
      overrideManual: { type: 'boolean', description: 'Менять и ручную раскладку по полкам' },
      dry_run: { type: 'boolean', description: 'true (по умолчанию) — только показать' },
      max_affected: { type: 'integer', minimum: 1, maximum: MAX_AFFECTED, description: 'Предел числа писем' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  handler: async (args, viewer) => {
    const obj = asObject(args);
    const rule = await ownRule(viewer.userId, requireId(obj, 'id'));
    const source = optionalEnum(obj, 'sourceFolder', [...AGENT_FOLDERS, 'all'] as const) ?? 'inbox';
    const requestedMailboxId = optionalId(obj, 'mailboxId');
    if (rule.imapAccountId != null && requestedMailboxId !== undefined && requestedMailboxId !== rule.imapAccountId) {
      throw new InvalidToolArgs(t('Правило привязано к конкретному ящику и не может применяться к другому ящику'));
    }
    const mailboxId = rule.imapAccountId ?? requestedMailboxId ?? undefined;
    const scope = await resolveScope({ userId: viewer.userId, role: viewer.role }, mailboxId ?? null);
    if (mailboxId !== undefined && scope.kind === 'all') throw NOT_FOUND('Почтовый ящик');
    const options: RuleApplication = {
      scope, folder: source === 'all' ? null : source as MailFolderKey,
      overrideManual: optionalBoolean(obj, 'overrideManual') ?? false,
    };
    const maxAffected = optionalLimit(obj, 'max_affected', DEFAULT_MAX_AFFECTED, MAX_AFFECTED);
    const preview = await previewRule(viewer.userId, rule, options);
    if (optionalBoolean(obj, 'dry_run') ?? true) {
      return { dryRun: true, ruleId: rule.id, matched: preview.matched, maxAffected, overLimit: preview.matched > maxAffected, sample: preview.sample };
    }
    if (preview.matched > maxAffected) {
      throw new InvalidToolArgs(`Правилу подходит писем: ${preview.matched} — больше предела ${maxAffected}. `
        + `Сузьте sourceFolder/mailboxId или передайте max_affected (не больше ${MAX_AFFECTED}).`);
    }
    // Журнал — до изменения: без записи массовая правка не проходит.
    await auditMailboxAccess(viewer.userId, 'mail_agent_rule_applied', {
      via: 'mcp', ruleId: rule.id, count: preview.matched, folder: source,
    });
    const changed = await applyRule(viewer.userId, rule, options);
    return { dryRun: false, ruleId: rule.id, matched: preview.matched, changed };
  },
};

export const mailRuleTools: McpTool[] = [listTool, createTool, updateTool, deleteTool, applyTool];
