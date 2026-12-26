import { describe, expect, it } from 'vitest';
import type { MailRule } from '../api';
import {
  emptyRuleForm, ruleActionsText, ruleFormError, ruleFormPayload, ruleMatchLabel, ruleToForm,
  RULE_FOLDER_OPTIONS, RULE_MATCH_OPTIONS, RULE_PRIORITY_MAX,
} from './mail-rule-form';

// Форма правил в интерфейсе отправляет те же поля, что принимает MCP
// (mail_create_rule): условия, действия, порядок, ящик.

const rule = (patch: Partial<MailRule> = {}): MailRule => ({
  id: 1, matchType: 'from_email', pattern: 'news@promo.example', category: null, labelId: null, folder: null,
  markRead: false, priority: 100, stopProcessing: false, enabled: true, imapAccountId: null, ...patch,
});

describe('форма правила почты: те же условия и действия, что у MCP', () => {
  it('предлагает все условия и все папки', () => {
    expect(RULE_MATCH_OPTIONS.map((o) => o.value)).toEqual(['from_email', 'from_domain', 'subject', 'to_email', 'list_id']);
    expect(RULE_FOLDER_OPTIONS.map((o) => o.value)).toEqual(['inbox', 'archive', 'spam', 'trash']);
  });

  it('домен отправителя → архив + «Рассылки»: правило того же вида, что заводит агент', () => {
    const form = { ...emptyRuleForm(), matchType: 'from_domain' as const, pattern: '  promo.example ', shelf: 'category:newsletter', folder: 'archive' as const };
    expect(ruleFormError(form)).toBeNull();
    expect(ruleFormPayload(form)).toEqual({
      matchType: 'from_domain', pattern: 'promo.example', category: 'newsletter', labelId: null, folder: 'archive',
      markRead: false, priority: 100, stopProcessing: false, enabled: true, imapAccountId: null,
    });
  });

  it('List-Id → прочитано, получатель → спам, личная полка, порядок, стоп, выключено, свой ящик', () => {
    expect(ruleFormPayload({ ...emptyRuleForm(), matchType: 'list_id', pattern: 'weekly.promo.example', markRead: true }))
      .toMatchObject({ matchType: 'list_id', category: null, labelId: null, folder: null, markRead: true });
    expect(ruleFormPayload({
      ...emptyRuleForm(), matchType: 'to_email', pattern: 'sales@company.example', shelf: 'label:7', folder: 'spam',
      priority: '10', stopProcessing: true, enabled: false, mailbox: '42',
    })).toEqual({
      matchType: 'to_email', pattern: 'sales@company.example', category: null, labelId: 7, folder: 'spam',
      markRead: false, priority: 10, stopProcessing: true, enabled: false, imapAccountId: 42,
    });
    expect(ruleFormPayload({ ...emptyRuleForm(), pattern: 'xx', folder: 'trash' }).folder).toBe('trash');
  });

  it('правило агента открывается в форме и уходит обратно без потерь', () => {
    const fromAgent = rule({
      matchType: 'from_domain', pattern: 'promo.example', category: 'newsletter', folder: 'archive',
      markRead: true, priority: 10, stopProcessing: true, enabled: false, imapAccountId: 42,
    });
    const { id: _id, ...fields } = fromAgent;
    expect(ruleFormPayload(ruleToForm(fromAgent))).toEqual(fields);
    const labelled = rule({ labelId: 7, folder: 'spam' });
    expect(ruleFormPayload(ruleToForm(labelled))).toMatchObject({ category: null, labelId: 7, folder: 'spam' });
  });

  it('снятые в форме действия уходят как null, а не пропадают из запроса', () => {
    const form = { ...ruleToForm(rule({ category: 'service', folder: 'archive', markRead: true })), shelf: '', folder: '' as const };
    expect(ruleFormPayload(form)).toMatchObject({ category: null, labelId: null, folder: null, markRead: true });
  });
});

describe('форма правила почты: те же проверки, что на сервере', () => {
  const ok = { ...emptyRuleForm(), pattern: 'promo.example', folder: 'archive' as const };

  it('значение условия — от 2 до 200 символов', () => {
    expect(ruleFormError({ ...ok, pattern: ' x ' })).toContain('не короче 2');
    expect(ruleFormError({ ...ok, pattern: 'x'.repeat(201) })).toContain('не длиннее 200');
    expect(ruleFormError({ ...ok, pattern: 'xx' })).toBeNull();
  });

  it('нужно хотя бы одно действие', () => {
    expect(ruleFormError({ ...ok, folder: '' })).toContain('хотя бы одно действие');
    expect(ruleFormError({ ...ok, folder: '', markRead: true })).toBeNull();
    expect(ruleFormError({ ...ok, folder: '', shelf: 'category:personal' })).toBeNull();
    expect(ruleFormError({ ...ok, folder: '', shelf: 'label:3' })).toBeNull();
  });

  it('порядок — целое от 0 до 10 000', () => {
    for (const priority of ['', 'abc', -1, 1.5, RULE_PRIORITY_MAX + 1]) {
      expect(ruleFormError({ ...ok, priority })).toContain('Порядок');
    }
    expect(ruleFormError({ ...ok, priority: 0 })).toBeNull();
    expect(ruleFormError({ ...ok, priority: String(RULE_PRIORITY_MAX) })).toBeNull();
  });

  it('ящик — «для всех» или id', () => {
    expect(ruleFormError({ ...ok, mailbox: 'unassigned' })).toContain('ящик');
    expect(ruleFormError({ ...ok, mailbox: '42' })).toBeNull();
  });
});

describe('правило словами', () => {
  const labelName = (id: number): string | undefined => (id === 7 ? 'Поставщики' : undefined);

  it('условие и действия', () => {
    expect(ruleMatchLabel('list_id')).toBe('рассылка (List-Id)');
    expect(ruleMatchLabel('to_email')).toBe('адрес получателя');
    expect(ruleActionsText(rule({ category: 'newsletter', folder: 'archive' }), labelName)).toBe('полка «Рассылки», в папку «Архив»');
    expect(ruleActionsText(rule({ labelId: 7, markRead: true }), labelName)).toBe('полка «Поставщики», пометить прочитанным');
    expect(ruleActionsText(rule({ labelId: 9 }), labelName)).toBe('полка «удалённая личная полка»');
    expect(ruleActionsText(rule({ folder: 'trash' }), labelName)).toBe('в папку «Корзина»');
  });
});
