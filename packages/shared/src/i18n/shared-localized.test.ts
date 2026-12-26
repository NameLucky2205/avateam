import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CHRONICLE_EVENT_GROUPS,
  COMPOSITE_FIELDS,
  PROJECT_ROLES,
  TASK_RETURN_REASONS,
  chronicleGroupLabel,
  closeDebtWarning,
  compositeSubfieldLabel,
  contractKindLabel,
  dateRangeProblem,
  devIncidentStatusLabel,
  fieldTypeLabel,
  fillReplyTemplate,
  formatCompositeValue,
  formatDateFieldDay,
  formatDecimalPlain,
  formatMttrMinutes,
  formatReaction,
  formatReturnReason,
  getLocalizedCompositeFields,
  getLocalizedFieldTypes,
  getLocalizedSections,
  invoiceDueNote,
  numberFieldError,
  partyStateLabel,
  partyStatePolicy,
  projectRoleLabel,
  reportWindows,
  sectionLabel,
  slaSettingsError,
  taskReturnReasonLabel,
} from '../index.js';
import { weekLabel } from '../workflow-home-kpis.js';
import type { CaseRow } from '../workflow-home-model.js';
import {
  amount,
  caseCountLabel,
  caseNouns,
  compactMoney,
  dueNote,
  filterValueLabel,
  footCountLabel,
  groupValue,
  monthOptions,
  shortDate,
  toCsv,
} from '../workflow-home-view.js';
import { registerLocaleCatalog, setDefaultLocale, setLocaleProvider } from './core.js';

const EN_TEST_CATALOG: Readonly<Record<string, string>> = {
  // helpdesk & dev-incidents
  'меньше минуты': 'less than a minute',
  '{minutes} мин': '{minutes} min',
  '{hours} ч': '{hours}h',
  '{hours} ч {minutes} мин': '{hours}h {minutes}m',
  '{days} дн': '{days}d',
  '{days} дн {hours} ч': '{days}d {hours}h',
  '{days} д': '{days}d',
  '{days} д {hours} ч': '{days}d {hours}h',
  'Идёт сбой': 'Ongoing',
  'Починен': 'Resolved',

  // project roles & task return reasons & chronicle
  'Разработчик': 'Developer',
  'Тимлид': 'Tech Lead',
  'Менеджер продукта': 'Product Manager',
  'Не работает': 'Not working',
  'Не по макету': 'Off mockup',
  'Другое': 'Other',
  'Комментарии': 'Comments',

  // composite fields
  'Адрес': 'Address',
  'Город': 'City',
  'Сумма': 'Amount',

  // contracts, document-workflows, invoice-due
  'Партнёрский договор': 'Partnership Agreement',
  'Действующая': 'Active',
  'Организация ликвидирована по данным ЕГРЮЛ — договор с ней создать нельзя.':
    'Organization is liquidated per registry — cannot create a contract.',
  'По счетам не оплачено {money}. Закрыть всё равно?':
    'Unpaid invoice balance of {money}. Close anyway?',
  'по договору: {days} раб. дн.': 'per contract: {days} bus. days',
  'по умолчанию: {days} раб. дн.': 'default: {days} bus. days',

  // date-fields, decimal, report-periods, sla
  '«{endName}» ({to}) не может быть раньше, чем «{startName}» ({from})':
    '"{endName}" ({to}) cannot be earlier than "{startName}" ({from})',
  'Поле «{label}» не может быть больше {max}': 'Field "{label}" cannot exceed {max}',
  'Конец периода не может быть раньше начала': 'Period end cannot be earlier than start',
  'Передайте лимиты уровней SLA': 'Provide SLA tier limits',
  'Выберите хотя бы один рабочий день': 'Select at least one working day',
  'Новое': 'New',
  'Для уровня «{level}» и статуса «{status}» укажите от 1 до {max} целых минут или оставьте поле пустым':
    'For tier "{level}" and status "{status}", enter 1 to {max} whole minutes or leave blank',

  // workflow-home-view
  'просрочка {days} дн': 'overdue {days}d',
  'сегодня': 'today',
  'через {days} дн': 'in {days}d',
  'показаны {shown} из {all}': 'showing {shown} of {all}',
  'найдено {found} из {all}': 'found {found} of {all}',
  'Сделки': 'Deals',
  'ждём': 'pending',
  'мои': 'mine',
  'Без этапа': 'No stage',
  'Без менеджера': 'Unassigned',
  'Город не указан': 'City not specified',
};

beforeEach(() => {
  registerLocaleCatalog('en', EN_TEST_CATALOG);
  setDefaultLocale('en');
});

afterEach(() => {
  setLocaleProvider(null);
  setDefaultLocale('ru');
  registerLocaleCatalog('en', {});
});

describe('shared EN localization', () => {
  it('localizes formatReaction and formatMttrMinutes in EN while preserving RU', () => {
    expect(formatReaction(30)).toBe('less than a minute');
    expect(formatReaction(12 * 60)).toBe('12 min');
    expect(formatReaction(2 * 3600 + 5 * 60)).toBe('2h 5m');
    expect(formatReaction(3 * 86400 + 4 * 3600)).toBe('3d 4h');
    expect(formatMttrMinutes(135)).toBe('2h 15m');
    expect(devIncidentStatusLabel('open')).toBe('Ongoing');

    setDefaultLocale('ru');
    expect(formatReaction(30)).toBe('меньше минуты');
    expect(formatReaction(2 * 3600 + 5 * 60)).toBe('2 ч 5 мин');
  });

  it('localizes projectRoleLabel, taskReturnReasonLabel, chronicleGroupLabel without mutating static constants', () => {
    expect(projectRoleLabel('developer')).toBe('Developer');
    expect(projectRoleLabel('product_manager')).toBe('Product Manager');
    expect(PROJECT_ROLES[0].label).toBe('Разработчик');

    expect(taskReturnReasonLabel('off_mockup')).toBe('Off mockup');
    expect(formatReturnReason('other', 'Broken import')).toBe('Other: Broken import');
    expect(TASK_RETURN_REASONS[2].label).toBe('Не по макету');

    expect(chronicleGroupLabel('comment')).toBe('Comments');
    expect(CHRONICLE_EVENT_GROUPS[0]?.label).toBe('Комментарии');
  });

  it('localizes formatCompositeValue and composite subfield labels', () => {
    expect(formatCompositeValue('currency', { amount: 1234.5, code: 'USD' })).toBe('1,234.5 USD');
    expect(compositeSubfieldLabel('address', 'city')).toBe('City');
    expect(getLocalizedCompositeFields()[0]?.name).toBe('Address');
    expect(COMPOSITE_FIELDS[0]?.name).toBe('Адрес');

    setDefaultLocale('ru');
    expect(formatCompositeValue('currency', { amount: 1234.5, code: 'USD' })).toBe('1\u00a0234,5 USD');
  });

  it('localizes sectionLabel and fieldTypeLabel via metamodel', () => {
    expect(sectionLabel('documents')).toBe('Documents');
    expect(sectionLabel('chronicle')).toBe('Activity Log');
    expect(sectionLabel('assistant')).toBe('AI Assistant');
    expect(getLocalizedSections().find((s) => s.key === 'dev')?.label).toBe('Development');

    expect(fieldTypeLabel('string')).toBe('Single-Line Text');
    expect(fieldTypeLabel('calc')).toBe('Formula Field');
    expect(fieldTypeLabel('fullname')).toBe('Full Name');
    expect(getLocalizedFieldTypes().find((f) => f.key === 'list')?.name).toBe('Dropdown');
  });

  it('localizes workflow-home-view formatters, plurals, dates, money, and CSV dialect', () => {
    expect(amount(1250.5)).toBe('$1,250.5');
    expect(amount(1250, 'EUR')).toBe('€1,250');
    expect(amount(1250, 'RUB')).toBe('1,250\u00a0₽');
    expect(compactMoney(7_780_000)).toBe('$7.78M');
    expect(compactMoney(657_000)).toBe('$657K');
    expect(compactMoney(50)).toBe('$50');

    expect(shortDate('2026-11-09', '2026-11-09')).toBe('11/09/2026');
    expect(dueNote('2026-11-06', '2026-11-09')).toEqual({ text: 'overdue 3d', tone: 'bad' });
    expect(dueNote('2026-11-09', '2026-11-09')).toEqual({ text: 'today', tone: 'warn' });
    expect(dueNote('2026-11-12', '2026-11-09')).toEqual({ text: 'in 3d', tone: '' });

    const rows = [
      { c: { kind: 'contract' } },
      { c: { kind: 'contract' } },
      { c: { kind: 'deal' } },
    ];
    expect(caseCountLabel(rows)).toBe('2 contracts, 1 deal');
    expect(caseCountLabel([], null)).toBe('0 contracts & deals');
    expect(caseNouns(rows, 'deal')).toEqual(['deal', 'deals', 'deals']);
    expect(footCountLabel(100, 946, 946, ['deal', 'deals', 'deals'])).toBe('showing 100 of 946 deals');
    expect(footCountLabel(50, 50, 946, ['deal', 'deals', 'deals'])).toBe('found 50 of 946 deals');

    expect(monthOptions(['2026-11-05', '2026-12-10'], '2026-11-01', 1, 4)).toEqual([
      ['m:2026-11', 'November 2026'],
      ['m:2026-12', 'December 2026'],
    ]);
    expect(filterValueLabel('kind', 'deal', (k) => k)).toBe('deals');
    expect(filterValueLabel('pay', 'wait', (k) => k)).toBe('pending');
    expect(filterValueLabel('due', 'm:2026-11', (k) => k)).toBe('November 2026');
    expect(filterValueLabel('mgr', 'me', (k) => k)).toBe('mine');

    const sampleRow: CaseRow = {
      type: 'case',
      id: 1,
      c: {
        id: 1, kind: 'deal', title: 'Enterprise', stage: null, stageName: null, stageColor: null,
        stageActive: true, partyId: null, assignees: [], amount: 1000, amountFromField: false,
        currency: 'USD', contractKind: null, invoiced: 0, paid: null, unallocated: null, debt: null,
        invoiceCount: 0, plannedDueAt: null, createdAt: '2026-11-01', updatedAt: '2026-11-01',
      },
      party: null, pay: 'wait', overdue: null, closedDebt: 0, nextDue: null, managers: [], managerIds: [],
    };
    expect(groupValue(sampleRow, 'stage')).toBe('No stage');
    expect(groupValue(sampleRow, 'mgr')).toBe('Unassigned');
    expect(groupValue(sampleRow, 'city')).toBe('City not specified');

    expect(weekLabel('2026-10-12')).toBe('Oct 12–18, 2026');
    expect(weekLabel('2026-09-28')).toBe('Sep 28 – Oct 4, 2026');
    expect(weekLabel('2026-10-18')).toBe('Oct 18');

    expect(toCsv(['Client', 'Amount'], [['Acme, Inc.', 12.5]])).toBe('\uFEFFClient,Amount\r\n"Acme, Inc.",12.5\r\n');
    setDefaultLocale('ru');
    expect(toCsv(['Клиент', 'Сумма'], [['ООО;Тест', 12.5]])).toBe('\uFEFFКлиент;Сумма\r\n"ООО;Тест";12,5\r\n');
  });

  it('localizes SLA, contracts, documents, dates, decimals, report periods, and reply templates in EN', () => {
    expect(slaSettingsError(null)).toBe('Provide SLA tier limits');
    expect(slaSettingsError({ schedule: { days: [], timeZone: 'UTC', from: '09:00', to: '18:00' }, levels: {} }))
      .toBe('Select at least one working day');
    expect(slaSettingsError({ levels: { Gold: { new: 0 } } }))
      .toBe('For tier "Gold" and status "New", enter 1 to 43200 whole minutes or leave blank');

    expect(contractKindLabel('partner')).toBe('Partnership Agreement');
    expect(partyStateLabel('ACTIVE')).toBe('Active');
    expect(partyStatePolicy('LIQUIDATED')).toEqual({
      level: 'block',
      message: 'Organization is liquidated per registry — cannot create a contract.',
    });

    expect(closeDebtWarning({ invoicedAmount: 15000, paidAmount: 5000, currency: 'USD' }))
      .toBe('Unpaid invoice balance of $10,000. Close anyway?');
    expect(invoiceDueNote('contract', 10)).toBe('per contract: 10 bus. days');
    expect(invoiceDueNote('default', 5)).toBe('default: 5 bus. days');

    expect(formatDateFieldDay('2026-10-20')).toBe('10/20/2026');
    expect(dateRangeProblem(
      [{ key: 'start', name: 'Start', type: 'date' }, { key: 'end', name: 'End', type: 'date' }],
      { start: '2026-10-20', end: '2026-10-10' },
    )?.message).toBe('"End" (10/10/2026) cannot be earlier than "Start" (10/20/2026)');

    expect(formatDecimalPlain(1234567.5)).toBe('1,234,567.5');
    expect(numberFieldError({ key: 'amount', name: 'Amount', type: 'money' }, 1_000_000_000_001))
      .toBe('Field "Amount" cannot exceed 1,000,000,000,000');

    expect(() => reportWindows({ preset: 'custom', from: '2026-11-10', to: '2026-11-01' }, 'UTC'))
      .toThrow('Period end cannot be earlier than start');

    expect(fillReplyTemplate('Hi {{client}}, ticket #{{number}} — {{operator}}', {
      clientName: 'Jane',
      ticketNumber: 42,
      operatorName: 'Alex',
    })).toBe('Hi Jane, ticket #42 — Alex');
  });
});
