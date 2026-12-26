// Форма правила почты: что человек выбрал → что уходит на сервер.
//
// Интерфейс обязан уметь то же, что MCP (mail_create_rule / mail_update_rule):
// те же условия, действия и границы. Иначе правило, которое завёл ИИ-агент,
// человек не может ни повторить, ни поправить — а форма, не знающая о папке,
// при сохранении молча её теряла бы. Проверки здесь повторяют серверные
// (apps/api/src/email/rule-schema.ts); сервер всё равно проверяет сам.

import type { MailRule, MailRuleCategory, MailRuleFolder, MailRuleInput, MailRuleMatchType } from '../api';
import { i18n, t } from '@/i18n';

export const RULE_PATTERN_MIN = 2;
export const RULE_PATTERN_MAX = 200;
export const RULE_PRIORITY_MAX = 10_000;
export const RULE_PRIORITY_DEFAULT = 100;

export const RULE_MATCH_OPTIONS: ReadonlyArray<{ value: MailRuleMatchType; label: string; short: string; placeholder: string }> = [
  { value: 'from_email', label: i18n('Адрес отправителя'), short: i18n('адрес отправителя'), placeholder: 'news@example.com' },
  { value: 'from_domain', label: i18n('Домен отправителя (с поддоменами)'), short: i18n('домен отправителя'), placeholder: 'example.com' },
  { value: 'subject', label: i18n('Слово в теме письма'), short: i18n('тема письма'), placeholder: i18n('счёт на оплату') },
  { value: 'to_email', label: i18n('Адрес получателя (Кому или Копия)'), short: i18n('адрес получателя'), placeholder: 'sales@company.ru' },
  { value: 'list_id', label: i18n('Рассылка (заголовок List-Id)'), short: i18n('рассылка (List-Id)'), placeholder: 'weekly.example.com' },
];

export const RULE_FOLDER_OPTIONS: ReadonlyArray<{ value: MailRuleFolder; label: string }> = [
  { value: 'inbox', label: i18n('Входящие') },
  { value: 'archive', label: i18n('Архив') },
  { value: 'spam', label: i18n('Спам') },
  { value: 'trash', label: i18n('Корзина') },
];

const CATEGORY_NAMES: Readonly<Record<MailRuleCategory, string>> = {
  personal: i18n('Переписка'), social: i18n('Соцсети'), newsletter: i18n('Рассылки'), service: i18n('Уведомления'),
};

/** Состояние формы. Полка и ящик — строками, как их отдаёт <select>. */
export interface RuleForm {
  matchType: MailRuleMatchType;
  pattern: string;
  /** '' — не класть на полку; 'category:newsletter' — встроенная; 'label:7' — личная. */
  shelf: string;
  /** '' — папку не менять. */
  folder: MailRuleFolder | '';
  markRead: boolean;
  /** Число из поля ввода; пустое поле даёт ''. */
  priority: number | string;
  stopProcessing: boolean;
  enabled: boolean;
  /** 'all' — для всех ящиков, иначе id подключённого ящика. */
  mailbox: string;
}

export function emptyRuleForm(): RuleForm {
  return {
    matchType: 'from_email', pattern: '', shelf: '', folder: '', markRead: false,
    priority: RULE_PRIORITY_DEFAULT, stopProcessing: false, enabled: true, mailbox: 'all',
  };
}

/** Правило → форма. Ничего не теряется: что пришло с сервера, то и уйдёт обратно. */
export function ruleToForm(rule: MailRule): RuleForm {
  return {
    matchType: rule.matchType,
    pattern: rule.pattern,
    shelf: rule.labelId != null ? `label:${rule.labelId}` : rule.category != null ? `category:${rule.category}` : '',
    folder: rule.folder ?? '',
    markRead: rule.markRead === true,
    priority: rule.priority ?? RULE_PRIORITY_DEFAULT,
    stopProcessing: rule.stopProcessing === true,
    enabled: rule.enabled !== false,
    mailbox: rule.imapAccountId != null ? String(rule.imapAccountId) : 'all',
  };
}

function shelfOf(shelf: string): { category: MailRuleCategory | null; labelId: number | null } {
  if (shelf.startsWith('label:')) return { category: null, labelId: Number(shelf.slice(6)) };
  if (shelf.startsWith('category:')) return { category: shelf.slice(9) as MailRuleCategory, labelId: null };
  return { category: null, labelId: null };
}

function priorityOf(value: number | string): number {
  return typeof value === 'number' ? value : value.trim() === '' ? Number.NaN : Number(value);
}

/** Что не так с формой — словами для человека; null — можно сохранять. */
export function ruleFormError(form: RuleForm): string | null {
  const pattern = form.pattern.trim();
  if (pattern.length < RULE_PATTERN_MIN) return t('Укажите значение условия — не короче {v0} символов', { v0: RULE_PATTERN_MIN });
  if (pattern.length > RULE_PATTERN_MAX) return t('Значение условия — не длиннее {v0} символов', { v0: RULE_PATTERN_MAX });
  const { category, labelId } = shelfOf(form.shelf);
  if (labelId != null && (!Number.isInteger(labelId) || labelId <= 0)) return t('Выберите полку заново');
  if (category == null && labelId == null && form.folder === '' && !form.markRead) {
    return t('Выберите хотя бы одно действие: полку, папку или «Пометить прочитанным»');
  }
  const priority = priorityOf(form.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > RULE_PRIORITY_MAX) {
    return t('Порядок — целое число от 0 до {v0}', { v0: RULE_PRIORITY_MAX });
  }
  if (form.mailbox !== 'all' && !(Number.isInteger(Number(form.mailbox)) && Number(form.mailbox) > 0)) {
    return t('Выберите почтовый ящик заново');
  }
  return null;
}

/**
 * Тело запроса. Все поля передаются явно, пустые — null: сервер не меняет то,
 * чего ему не передали, и снятая в форме папка иначе осталась бы у правила.
 */
export function ruleFormPayload(form: RuleForm): Required<MailRuleInput> {
  const { category, labelId } = shelfOf(form.shelf);
  return {
    matchType: form.matchType,
    pattern: form.pattern.trim(),
    category,
    labelId,
    folder: form.folder === '' ? null : form.folder,
    markRead: form.markRead,
    priority: priorityOf(form.priority),
    stopProcessing: form.stopProcessing,
    enabled: form.enabled,
    imapAccountId: form.mailbox === 'all' ? null : Number(form.mailbox),
  };
}

export function ruleMatchLabel(matchType: string): string {
  const raw = RULE_MATCH_OPTIONS.find((o) => o.value === matchType)?.short;
  return raw ? t(raw) : matchType;
}

type RuleActions = Pick<MailRuleInput, 'category' | 'labelId' | 'folder' | 'markRead'>;

/** Действия правила словами: «полка «Рассылки», в папку «Архив», пометить прочитанным». */
export function ruleActionsText(rule: RuleActions, labelName: (id: number) => string | undefined): string {
  const parts: string[] = [];
  if (rule.labelId != null) parts.push(t('полка «{v0}»', { v0: labelName(rule.labelId) ?? t('удалённая личная полка') }));
  else if (rule.category != null) parts.push(t('полка «{v0}»', { v0: CATEGORY_NAMES[rule.category] ? t(CATEGORY_NAMES[rule.category]) : rule.category }));
  if (rule.folder != null) {
    const rawFolder = RULE_FOLDER_OPTIONS.find((f) => f.value === rule.folder)?.label;
    parts.push(t('в папку «{v0}»', { v0: rawFolder ? t(rawFolder) : rule.folder }));
  }
  if (rule.markRead) parts.push(t('пометить прочитанным'));
  return parts.length ? parts.join(', ') : t('без действий');
}
