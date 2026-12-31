// Правила раскладки писем, заданные человеком (или его ИИ-агентом по MCP).
//
// Встроенные признаки угадывают не всегда: «Портал поставщиков» пишет с живого
// адреса, а знакомый подрядчик — с адреса вида no-reply. Правило человека
// сильнее любой догадки: сказал «письма отсюда — в уведомления», значит так.
//
// Правило = условие (адрес/домен отправителя, слово в теме, получатель,
// List-Id) + действия (полка, папка, «прочитано»). Порядок — priority, затем
// точность условия; stop_processing обрывает разбор (0286_mail_rules_actions).

import { pool, bypassQuery } from '../db.js';
import { accountId } from '../metamodel.js';
import type { MailCategory } from './classify.js';
import type { MailScope, MailFolderKey } from './model.js';
import { scopeCond } from './mail-scope-sql.js';

export const MATCH_TYPES = ['from_email', 'from_domain', 'subject', 'to_email', 'list_id'] as const;
export type MatchType = (typeof MATCH_TYPES)[number];

/** Куда правило может переложить письмо. «Исходящие» — очередь отправки, туда нельзя. */
export const RULE_FOLDERS = ['inbox', 'archive', 'spam', 'trash'] as const;
export type RuleFolder = (typeof RULE_FOLDERS)[number];

export const DEFAULT_RULE_PRIORITY = 100;

export interface MailRule {
  id: number;
  matchType: MatchType;
  pattern: string;
  category: MailCategory | null;
  labelId?: number | null;
  /** Переложить в папку; null — не трогать. */
  folder?: RuleFolder | null;
  markRead?: boolean;
  /** Меньше — раньше. Старые правила — 100. */
  priority?: number;
  stopProcessing?: boolean;
  /** false — правило хранится, но не срабатывает. undefined = включено. */
  enabled?: boolean;
  /** Только для этого подключённого ящика; null — для всех. */
  imapAccountId?: number | null;
}

export interface MailRuleInput {
  matchType: MatchType;
  pattern: string;
  category?: MailCategory | null;
  labelId?: number | null;
  folder?: RuleFolder | null;
  markRead?: boolean;
  priority?: number;
  stopProcessing?: boolean;
  enabled?: boolean;
  imapAccountId?: number | null;
}

/** Что известно о письме при разборе: кроме отправителя и темы — получатели и List-Id. */
export interface RuleMailExtra {
  /** Адреса To и Cc. */
  to?: readonly string[];
  listId?: string | null;
}

/** Подходит ли правило письму. Сравнение без учёта регистра. */
export function ruleMatches(rule: MailRule, fromEmail: string, subject: string, extra: RuleMailExtra = {}): boolean {
  const from = (fromEmail ?? '').trim().toLowerCase();
  const pattern = rule.pattern.trim().toLowerCase();
  if (!pattern) return false;

  switch (rule.matchType) {
    case 'from_email':
      return from === pattern;
    // Домен сравниваем с учётом поддоменов: правило на «mos.ru» должно ловить и
    // «portalmarket.mos.ru», иначе его пришлось бы заводить на каждый поддомен.
    case 'from_domain': {
      const domain = from.slice(from.lastIndexOf('@') + 1);
      return domain === pattern || domain.endsWith(`.${pattern}`);
    }
    case 'subject':
      return (subject ?? '').toLowerCase().includes(pattern);
    case 'to_email':
      return (extra.to ?? []).some((a) => a.trim().toLowerCase() === pattern);
    // List-Id бывает «Имя <id.example.com>» — ищем образец как подстроку.
    case 'list_id':
      return (extra.listId ?? '').toLowerCase().includes(pattern);
    default:
      return false;
  }
}

// Точное условие важнее общего: адрес важнее домена, домен важнее слова в
// теме. Иначе широкое правило перебивало бы точечное исключение.
const SPECIFICITY: Record<MatchType, number> = {
  from_email: 0, list_id: 1, to_email: 2, from_domain: 3, subject: 4,
};

/** Правила в порядке разбора: priority, затем точность условия, затем id. */
export function orderedRules(rules: readonly MailRule[]): MailRule[] {
  return [...rules].sort((a, b) =>
    (a.priority ?? DEFAULT_RULE_PRIORITY) - (b.priority ?? DEFAULT_RULE_PRIORITY)
    || SPECIFICITY[a.matchType] - SPECIFICITY[b.matchType]
    || a.id - b.id);
}

/** Итог разбора письма правилами человека. */
export interface RuleOutcome {
  category: MailCategory | null;
  labelIds: number[];
  folder: RuleFolder | null;
  markRead: boolean;
  ruleIds: number[];
}

/**
 * Разобрать письмо правилами. Полку и папку задаёт первое подходящее правило,
 * личные полки и «прочитано» накапливаются; stop_processing обрывает разбор.
 * imapAccountId — ящик, куда пришло письмо: правило другого ящика не срабатывает.
 */
export function evaluateRules(
  rules: readonly MailRule[], fromEmail: string, subject: string,
  extra: RuleMailExtra = {}, imapAccountId: number | null = null,
): RuleOutcome {
  const out: RuleOutcome = { category: null, labelIds: [], folder: null, markRead: false, ruleIds: [] };
  const labels = new Set<number>();
  for (const rule of orderedRules(rules)) {
    if (rule.enabled === false) continue;
    if (rule.imapAccountId != null && rule.imapAccountId !== imapAccountId) continue;
    if (!ruleMatches(rule, fromEmail, subject, extra)) continue;
    out.ruleIds.push(rule.id);
    if (out.category == null && rule.category != null) out.category = rule.category;
    if (rule.labelId != null) labels.add(rule.labelId);
    if (out.folder == null && rule.folder != null) out.folder = rule.folder;
    if (rule.markRead) out.markRead = true;
    if (rule.stopProcessing) break;
  }
  return { ...out, labelIds: [...labels] };
}

/** Первая подходящая встроенная полка по правилам человека, иначе null. */
export function categoryByRules(
  rules: readonly MailRule[], fromEmail: string, subject: string, extra: RuleMailExtra = {},
): MailCategory | null {
  return evaluateRules(rules, fromEmail, subject, extra).category;
}

/** Все личные полки, чьи правила подошли письму. */
export function labelsByRules(
  rules: readonly MailRule[], fromEmail: string, subject: string, extra: RuleMailExtra = {},
): number[] {
  return evaluateRules(rules, fromEmail, subject, extra).labelIds;
}

// ─── Хранение ────────────────────────────────────────────────────────────────

const RULE_COLUMNS = `id, match_type AS "matchType", pattern, category, label_id AS "labelId",
  folder, mark_read AS "markRead", priority, stop_processing AS "stopProcessing", enabled,
  imap_account_id AS "imapAccountId"`;

interface RuleRow extends Omit<MailRule, 'id' | 'labelId' | 'imapAccountId'> {
  id: number | string;
  labelId: number | string | null;
  imapAccountId: number | string | null;
}

function toRule(r: RuleRow): MailRule {
  return {
    ...r,
    id: Number(r.id),
    labelId: r.labelId == null ? null : Number(r.labelId),
    imapAccountId: r.imapAccountId == null ? null : Number(r.imapAccountId),
  };
}

const badRequest = (message: string): Error => Object.assign(new Error(message), { status: 400 });
const notFound = (message: string): Error => Object.assign(new Error(message), { status: 404 });

/** Цели правила принадлежат его владельцу: чужую полку или чужой ящик не подставить. */
async function checkTargets(userId: number, input: Partial<MailRuleInput>): Promise<void> {
  if (input.category != null && input.labelId != null) {
    throw badRequest('Выберите одну полку для правила');
  }
  const acc = await accountId();
  if (input.labelId != null) {
    const found = await pool.query(
      'SELECT 1 FROM email_labels WHERE id=$1 AND account_id=$2 AND user_id=$3',
      [input.labelId, acc, userId],
    );
    if (!found.rowCount) throw notFound('Личная полка не найдена');
  }
  if (input.imapAccountId != null) {
    const found = await pool.query(
      'SELECT 1 FROM email_imap_accounts WHERE id=$1 AND account_id=$2 AND user_id=$3',
      [input.imapAccountId, acc, userId],
    );
    if (!found.rowCount) throw notFound('Почтовый ящик не найден');
  }
}

function hasAction(input: Partial<MailRuleInput>): boolean {
  return input.category != null || input.labelId != null || input.folder != null || input.markRead === true;
}

/** Ошибки ограничений базы → понятный ответ, а не «внутренняя ошибка». */
function mapConstraintError(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === '23505') throw Object.assign(new Error('Правило с таким условием уже существует'), { status: 409 });
  if (code === '23514') throw badRequest('Правилу нужно хотя бы одно действие и не больше одной полки');
  throw error;
}

export async function listRules(userId: number): Promise<MailRule[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${RULE_COLUMNS} FROM mail_rules WHERE account_id=$1 AND user_id=$2 ORDER BY priority, id`,
    [acc, userId]
  )).rows as RuleRow[];
  return rows.map(toRule);
}

export async function getRule(userId: number, id: number): Promise<MailRule | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT ${RULE_COLUMNS} FROM mail_rules WHERE account_id=$1 AND user_id=$2 AND id=$3`,
    [acc, userId, id],
  )).rows[0] as RuleRow | undefined;
  return row ? toRule(row) : null;
}

/** Фоновый IMAP работает вне HTTP-контекста: аккаунт передаётся явно. */
export async function listRulesForSync(acc: number, userId: number): Promise<MailRule[]> {
  const rows = (await bypassQuery(
    `SELECT ${RULE_COLUMNS} FROM mail_rules WHERE account_id=$1 AND user_id=$2 AND enabled ORDER BY priority, id`,
    [acc, userId],
  )).rows as RuleRow[];
  return rows.map(toRule);
}

/**
 * Завести правило. То же условие в том же ящике — не второе правило, а правка
 * первого: так «правило уже есть» не становится тупиком для человека.
 */
export async function createRule(
  userId: number, input: MailRuleInput,
): Promise<MailRule> {
  if (!hasAction(input)) throw badRequest('Правилу нужно хотя бы одно действие: полка, папка или «прочитано»');
  await checkTargets(userId, input);
  const acc = await accountId();
  try {
    const row = (await pool.query(
      `INSERT INTO mail_rules (account_id, user_id, match_type, pattern, category, label_id,
                               folder, mark_read, priority, stop_processing, enabled, imap_account_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (account_id, user_id, match_type, pattern, (COALESCE(imap_account_id, 0)))
         -- Полка — всегда из запроса. Остальное меняем, только если передано:
         -- «Всегда класть в полку» из письма знает лишь адрес и полку и не
         -- должно молча снимать с того же правила «в архив» или выключение.
         DO UPDATE SET category = EXCLUDED.category, label_id = EXCLUDED.label_id,
                       folder = CASE WHEN $13 THEN EXCLUDED.folder ELSE mail_rules.folder END,
                       mark_read = CASE WHEN $14 THEN EXCLUDED.mark_read ELSE mail_rules.mark_read END,
                       priority = CASE WHEN $15 THEN EXCLUDED.priority ELSE mail_rules.priority END,
                       stop_processing = CASE WHEN $16 THEN EXCLUDED.stop_processing ELSE mail_rules.stop_processing END,
                       enabled = CASE WHEN $17 THEN EXCLUDED.enabled ELSE mail_rules.enabled END,
                       updated_at = now()
       RETURNING ${RULE_COLUMNS}`,
      [acc, userId, input.matchType, input.pattern.trim(), input.category ?? null, input.labelId ?? null,
       input.folder ?? null, input.markRead ?? false, input.priority ?? DEFAULT_RULE_PRIORITY,
       input.stopProcessing ?? false, input.enabled ?? true, input.imapAccountId ?? null,
       input.folder !== undefined, input.markRead !== undefined, input.priority !== undefined,
       input.stopProcessing !== undefined, input.enabled !== undefined]
    )).rows[0] as RuleRow;
    return toRule(row);
  } catch (error) {
    return mapConstraintError(error);
  }
}

// Поля, которые правка меняет, только если они переданы: форма в интерфейсе
// знает лишь условие и полку и не должна сбрасывать то, что задал агент.
const OPTIONAL_COLUMNS: ReadonlyArray<[keyof MailRuleInput, string]> = [
  ['folder', 'folder'], ['markRead', 'mark_read'], ['priority', 'priority'],
  ['stopProcessing', 'stop_processing'], ['enabled', 'enabled'], ['imapAccountId', 'imap_account_id'],
];

/** Правка существующего правила принадлежит только его владельцу. */
export async function updateRule(
  userId: number, id: number, input: MailRuleInput,
): Promise<MailRule | null> {
  await checkTargets(userId, input);
  const acc = await accountId();
  const params: unknown[] = [acc, userId, id, input.matchType, input.pattern.trim(), input.category ?? null, input.labelId ?? null];
  const sets = ['match_type=$4', 'pattern=$5', 'category=$6', 'label_id=$7', 'updated_at=now()'];
  for (const [key, column] of OPTIONAL_COLUMNS) {
    if (input[key] === undefined) continue;
    params.push(input[key]);
    sets.push(`${column}=$${params.length}`);
  }
  try {
    const row = (await pool.query(
      `UPDATE mail_rules SET ${sets.join(', ')}
         WHERE account_id=$1 AND user_id=$2 AND id=$3
         RETURNING ${RULE_COLUMNS}`,
      params,
    )).rows[0] as RuleRow | undefined;
    return row ? toRule(row) : null;
  } catch (error) {
    return mapConstraintError(error);
  }
}

export async function deleteRule(userId: number, id: number): Promise<boolean> {
  const acc = await accountId();
  const res = await pool.query(
    'DELETE FROM mail_rules WHERE id=$3 AND account_id=$1 AND user_id=$2', [acc, userId, id]
  );
  return (res.rowCount ?? 0) > 0;
}

// ─── Применение к уже полученным письмам ─────────────────────────────────────

/**
 * Применить правило к уже полученным письмам.
 *
 * Заводя правило, человек ожидает, что разберётся и накопившееся, а не только
 * будущее: иначе полка остаётся замусоренной, и правило выглядит не работающим.
 * Возвращает число переложенных писем.
 */
export interface RuleApplication {
  scope?: MailScope;
  /** undefined retains the legacy inbox scope; null means all received mail. */
  folder?: MailFolderKey | null;
  overrideManual?: boolean;
}

/** SQL-условие правила над письмом `m`. Образец уже в params под индексом patternIdx. */
function ruleConditionSql(matchType: MatchType, patternIdx: number): string {
  const p = `$${patternIdx}`;
  switch (matchType) {
    case 'from_email':
      return `lower(btrim(m.from_email)) = ${p}`;
    case 'from_domain':
      return `(lower(split_part(btrim(m.from_email), '@', 2)) = ${p}
          OR right(lower(split_part(btrim(m.from_email), '@', 2)), length(${p}) + 1) = '.' || ${p})`;
    case 'subject':
      return `position(${p} in lower(m.subject)) > 0`;
    case 'to_email':
      return `(EXISTS (SELECT 1 FROM jsonb_array_elements(m.to_addrs) t WHERE lower(btrim(t->>'email')) = ${p})
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(m.cc_addrs) c WHERE lower(btrim(c->>'email')) = ${p}))`;
    case 'list_id':
      return `position(${p} in lower(COALESCE(m.list_id, ''))) > 0`;
    default:
      throw badRequest('Неизвестное условие правила');
  }
}

/**
 * Отбор писем правила: только входящие ящиков владельца, нужная папка и ящик.
 * params: $1 — аккаунт, $2 — цель полки (для старой формы запроса), $3 — образец,
 * $4 — владелец; дальше — папка и ящик.
 */
function ruleMessageWhere(userId: number, acc: number, rule: MailRule, options: RuleApplication): { params: unknown[]; conditions: string[] } {
  const params: unknown[] = [acc, rule.labelId ?? rule.category, rule.pattern.trim().toLowerCase(), userId];
  const folder = options.folder === undefined ? 'inbox' : options.folder;
  const conditions = [
    'm.account_id = $1',
    "m.direction = 'in'",
    `EXISTS (SELECT 1 FROM email_mailboxes b
              WHERE b.id = m.mailbox_id AND b.account_id = $1 AND b.user_id = $4)`,
    ruleConditionSql(rule.matchType, 3),
  ];
  if (folder === 'starred') {
    conditions.push("m.is_starred AND m.folder NOT IN ('trash', 'spam')");
  } else if (folder !== null) {
    params.push(folder);
    conditions.push(`m.folder = $${params.length}`);
  }
  const box = scopeCond(params, options.scope ?? { kind: 'all' });
  if (box) conditions.push(box);
  // Правило конкретного ящика не имеет права затрагивать письма других ящиков
  // даже при пустом или более широком options.scope (#471).
  if (rule.imapAccountId != null) {
    params.push(rule.imapAccountId);
    conditions.push(`m.imap_account_id = $${params.length}`);
  }
  return { params, conditions };
}

/**
 * $2 (цель полки) нужен только запросам полки; остальным запросам отбора он
 * не нужен, а Postgres не принимает параметр без типа. Условие всегда истинно
 * (NULL IS NOT DISTINCT FROM NULL) и только называет тип — номера параметров
 * у всех запросов отбора остаются одними.
 */
const SHELF_PARAM_ANCHOR = '$2::text IS NOT DISTINCT FROM $2::text';

export async function applyRule(userId: number, rule: MailRule, options: RuleApplication = {}): Promise<number> {
  const acc = await accountId();
  const { params, conditions } = ruleMessageWhere(userId, acc, rule, options);
  let changed = 0;

  if (rule.labelId != null) {
    const res = await pool.query(
      `INSERT INTO email_message_labels (message_id, label_id)
       SELECT m.id, $2 FROM email_messages m
       WHERE ${conditions.join(' AND ')}
       ON CONFLICT (message_id, label_id) DO NOTHING`, params,
    );
    changed = res.rowCount ?? 0;
  } else if (rule.category != null) {
    // Explicit bulk application can replace an earlier manual classification.
    // Legacy callers retain the previous protection unless they opt in.
    const shelf = [...conditions];
    if (!options.overrideManual) shelf.push('NOT m.category_manual');
    shelf.push('(m.category IS DISTINCT FROM $2 OR NOT m.category_manual)');
    const res = await pool.query(
      `UPDATE email_messages m SET category = $2, category_manual = true
        WHERE ${shelf.join(' AND ')}`, params,
    );
    changed = res.rowCount ?? 0;
  }
  // Действия над папкой и прочтением — после полки: отбор писем тот же, иначе
  // переложенное в архив перестало бы подходить под «во входящих».
  if (rule.markRead) {
    const res = await pool.query(
      `UPDATE email_messages m SET is_read = TRUE
        WHERE ${conditions.join(' AND ')} AND ${SHELF_PARAM_ANCHOR} AND NOT m.is_read`, params,
    );
    changed = Math.max(changed, res.rowCount ?? 0);
  }
  if (rule.folder != null) {
    const res = await pool.query(
      `UPDATE email_messages m SET folder = $${params.length + 1}
        WHERE ${conditions.join(' AND ')} AND ${SHELF_PARAM_ANCHOR} AND m.folder <> $${params.length + 1}`, [...params, rule.folder],
    );
    changed = Math.max(changed, res.rowCount ?? 0);
  }
  return changed;
}

/** Письмо, которое затронет правило, — для предпросмотра. */
export interface RulePreviewItem {
  id: number;
  folder: string;
  fromEmail: string;
  subject: string;
  date: string;
  unread: boolean;
}

export const RULE_PREVIEW_SAMPLE = 20;

/** Сколько писем подходит правилу и первые из них — без изменений (dry run). */
export async function previewRule(
  userId: number, rule: MailRule, options: RuleApplication = {},
): Promise<{ matched: number; sample: RulePreviewItem[] }> {
  const acc = await accountId();
  const { params, conditions } = ruleMessageWhere(userId, acc, rule, options);
  const where = `${conditions.join(' AND ')} AND ${SHELF_PARAM_ANCHOR}`;
  const matched = Number((await pool.query(
    `SELECT count(*)::int AS n FROM email_messages m WHERE ${where}`, params,
  )).rows[0]?.n ?? 0);
  const sample = (await pool.query(
    `SELECT m.id, m.folder, m.from_email AS "fromEmail", m.subject,
            COALESCE(m.sent_at, m.created_at) AS date, NOT m.is_read AS unread
       FROM email_messages m WHERE ${where}
      ORDER BY COALESCE(m.sent_at, m.created_at) DESC, m.id DESC
      LIMIT ${RULE_PREVIEW_SAMPLE}`, params,
  )).rows as Array<RulePreviewItem & { id: number | string; date: Date | string }>;
  return {
    matched,
    sample: sample.map((r) => ({ ...r, id: Number(r.id), date: new Date(r.date).toISOString() })),
  };
}
