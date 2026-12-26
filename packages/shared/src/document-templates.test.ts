import { describe, expect, it } from 'vitest';
import {
  PRINT_FORMS_SETTINGS, TEMPLATES_SETTINGS, TEMPLATE_FIELD_GROUPS, TEMPLATE_FIELDS, templateAppliesTo, templateFieldByKey, templateTypesFor,
  describeMissing, templateFieldSource,
} from './document-templates';

/**
 * Жучок №202: два пункта настроек — «Шаблоны договоров (Word)» и «Шаблоны
 * документов», — а у сделки «шаблонов документов нет», хотя договорный шаблон
 * загружен (вид «Договор» стоит по умолчанию).
 */
describe('шаблоны: один раздел и к каким записям применимы', () => {
  it('обе части — в одном разделе «Шаблоны документов»', () => {
    expect(TEMPLATES_SETTINGS).toBe('Настройки → Шаблоны документов → Договоры Word');
    expect(PRINT_FORMS_SETTINGS).toBe('Настройки → Шаблоны документов → Печатные формы');
  });

  it('сделке — её шаблоны и шаблоны договора: сделка оформляется договором', () => {
    expect(templateTypesFor('deal')).toEqual(['deal', 'contract']);
    expect(templateAppliesTo('contract', 'deal')).toBe(true);
    expect(templateAppliesTo('deal', 'deal')).toBe(true);
  });

  it('договору и другим типам — только свои; шаблон «для любого типа» — всем', () => {
    expect(templateTypesFor('contract')).toEqual(['contract']);
    expect(templateAppliesTo('deal', 'contract')).toBe(false);
    expect(templateAppliesTo('contract', 'task')).toBe(false);
    expect(templateAppliesTo(null, 'task')).toBe(true);
  });
});

/**
 * Каталог полей — единственный источник: по нему сервер проверяет теги
 * шаблона и подставляет значения, а интерфейс рисует панель «Поля». Ошибка
 * в нём расползается по обоим сразу, поэтому проверяем его форму целиком.
 */
describe('каталог полей шаблонов', () => {
  it('ключи уникальны и записаны как группа.поле латиницей', () => {
    const keys = TEMPLATE_FIELDS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('у каждого поля понятная подпись и пример, подписи не повторяются', () => {
    const labels = TEMPLATE_FIELDS.map((f) => f.label);
    expect(new Set(labels).size).toBe(labels.length);
    for (const field of TEMPLATE_FIELDS) {
      expect(field.label.length).toBeGreaterThan(2);
      expect(field.example.length).toBeGreaterThan(0);
      expect(field.key.startsWith(`${field.group}.`)).toBe(true);
    }
  });

  it('реквизиты контрагента и нашей организации — один и тот же набор', () => {
    const suffixes = (group: string) => TEMPLATE_FIELDS
      .filter((f) => f.group === group).map((f) => f.key.split('.')[1]);
    expect(suffixes('our')).toEqual(suffixes('party'));
    expect(suffixes('party')).toContain('signer');
  });

  it('все группы описаны, и у каждой есть поля', () => {
    for (const group of Object.keys(TEMPLATE_FIELD_GROUPS)) {
      expect(TEMPLATE_FIELDS.some((f) => f.group === group)).toBe(true);
    }
  });

  it('поиск по ключу не находит служебные свойства объекта', () => {
    expect(templateFieldByKey('party.inn')?.label).toBe('ИНН контрагента');
    expect(templateFieldByKey('__proto__')).toBeUndefined();
    expect(templateFieldByKey('constructor')).toBeUndefined();
    expect(templateFieldByKey('toString')).toBeUndefined();
  });
});

describe('откуда значение поля', () => {
  it('город, НДС и номер — не из карточки, а из настроек шаблонов', () => {
    expect(templateFieldSource('doc.city')).toContain('Шаблоны документов → Договоры Word');
    expect(templateFieldSource('contract.vat_text')).toContain('НДС');
    expect(templateFieldSource('doc.number')).toContain('правилу номера');
    // GitLab #122: реквизиты нашей стороны — в карточке, а не в настройках.
    expect(templateFieldSource('our.inn')).toBe('Карточка нашей организации (выбирается: Настройки → Шаблоны документов → Договоры Word → Наша сторона)');
    expect(templateFieldSource('party.inn')).toBe('Карточка контрагента');
  });

  it('условия оплаты — из дела Документооборота, а не из карточки договора (GitLab #123)', () => {
    expect(templateFieldSource('contract.payment_terms')).toBe('Документооборот → дело → «Деньги» → «Изменить сумму и условия»');
    expect(templateFieldSource('contract.subject')).toBe('Карточка договора');
  });

  it('пустые поля называются по месту, где их заполнить', () => {
    expect(describeMissing([
      { label: 'ИНН контрагента', source: 'Карточка контрагента' },
      { label: 'Город', source: 'Настройки' },
      { label: 'КПП контрагента', source: 'Карточка контрагента' },
    ])).toBe('Не заполнено: ИНН контрагента, КПП контрагента (Карточка контрагента); Город (Настройки)');
  });
});
