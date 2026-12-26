import { describe, expect, it } from 'vitest';
import {
  localizeFieldName,
  localizeFieldSetName,
  localizeListOptionLabel,
  localizeObjectTypeName,
  localizePermissionRoleName,
  localizeStatusName,
  localizeStatusSetName,
  localizeTeamName,
} from './metamodel.js';
import { getLocalizedSections, sectionLabel } from '../sections.js';
import { fieldTypeLabel, getLocalizedFieldTypes } from '../field-types.js';

describe('i18n metamodel localization', () => {
  it('translates canonical system labels bidirectionally while preserving custom names', () => {
    // RU -> EN
    expect(localizeObjectTypeName('deal', 'Сделка', 'en')).toBe('Deal');
    expect(localizeStatusName('offer', 'Коммерческое предложение', 'deal', 'en')).toBe('Proposal');
    expect(localizeFieldName('amount', 'Сумма сделки', 'deal', 'en')).toBe('Deal Amount');
    expect(localizeFieldSetName('Реквизиты', 'en')).toBe('Company Details');
    expect(localizeListOptionLabel('Вручную', 'en')).toBe('Manual');
    expect(localizeStatusSetName('Воронка продаж', 'en')).toBe('Sales Pipeline');
    expect(localizePermissionRoleName('support-l1', 'Техподдержка · 1-я линия', 'en')).toBe('Support · Tier 1');
    expect(localizeTeamName('Отдел продаж', 'en')).toBe('Sales');

    // EN -> RU (seeded in EN, switched live to RU)
    expect(localizeObjectTypeName('deal', 'Deal', 'ru')).toBe('Сделка');
    expect(localizeStatusName('offer', 'Proposal', 'deal', 'ru')).toBe('Коммерческое предложение');
    expect(localizeFieldName('amount', 'Deal Amount', 'deal', 'ru')).toBe('Сумма сделки');

    // Custom admin-renamed labels are NEVER mangled
    expect(localizeObjectTypeName('deal', 'Заказ клиента', 'en')).toBe('Заказ клиента');
    expect(localizeStatusName('offer', 'Согласование бюджета', 'deal', 'en')).toBe('Согласование бюджета');
    expect(localizeFieldName('amount', 'Итого по КП', 'deal', 'en')).toBe('Итого по КП');
  });

  it('exposes localized sections and field types without mutating static Russian constants', () => {
    expect(sectionLabel('mail', 'ru')).toBe('Почта');
    expect(sectionLabel('mail', 'en')).toBe('Mail');
    expect(getLocalizedSections('en').find((s) => s.key === 'dev')?.label).toBe('Development');

    expect(fieldTypeLabel('money', 'ru')).toBe('Деньги');
    expect(fieldTypeLabel('money', 'en')).toBe('Money');
    expect(getLocalizedFieldTypes('en').find((f) => f.key === 'calc')?.name).toBe('Formula Field');
  });
});
