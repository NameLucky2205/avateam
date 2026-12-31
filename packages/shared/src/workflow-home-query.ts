import { z } from 'zod';
import type { WorkflowStage } from './document-workflows.js';
import { getLocale, t } from './i18n/core.js';
import { intlLocale } from './i18n/format.js';
import { isValidTimezone } from './timezone.js';
import {
  TAB_FILTERS, buildRows, isOrphanInvoice, matches, orphanSummary,
  parseSearch, type CaseRow, type FilterKey, type Filters, type HomeRow,
  type HomeRows, type HomeTab, type WorkflowHomeData, type OrphanSummary, type ParsedSearch, type SearchDict, type TodayGroup, type TodayItem,
} from './workflow-home-model.js';
import {
  BUILT_IN_VIEWS, COLUMNS, DUE_FIXED, KIND_OPTIONS, LIFE_OPTIONS, ORPHAN_GROUP, TAB_LABELS,
  caseNouns, exportCell, groupValue, moneyCells, monthOptions, payOptions, sortRows, toCsv,
} from './workflow-home-view.js';
import { buildKpis, debtNotes, type Kpi } from './workflow-home-kpis.js';
import { invoiceOwners, workflowHomeTotals, type WorkflowHomeMoney } from './workflow-home-money.js';
export { workflowHomeTotals, type WorkflowHomeMoney } from './workflow-home-money.js';
import { citiesOf, type MapCity } from './workflow-home-map.js';

export type { WorkflowHomeData } from './workflow-home-model.js';
export type WorkflowHomeRow = HomeRow | TodayItem;
export type WorkflowHomeFilters = Filters;
export type WorkflowHomeTab = HomeTab;

const text = z.string().max(300);
const amount = z.string().max(32).refine(value => Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1e15);
export const workflowHomeFiltersSchema = z.object({
  kind: z.enum(['deal', 'contract']).optional(), life: z.enum(['active', 'closed']).optional(),
  stage: text.optional(), pay: z.enum(['written_off', 'none', 'wait', 'overdue', 'paid', 'partial', 'closed', 'unknown', 'legacy']).optional(),
  due: z.string().regex(/^(?:past|today|week|none|month|next|m:\d{4}-(?:0[1-9]|1[0-2]))$/).optional(),
  created: z.string().regex(/^(?:30|month|prev|year|m:\d{4}-(?:0[1-9]|1[0-2]))$/).optional(),
  type: text.optional(), region: text.optional(), city: text.optional(), mgr: text.optional(),
  min: amount.optional(), max: amount.optional(), inn: z.string().max(20).optional(), text: z.string().max(500).optional(),
}).strict();

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, 'Укажите существующую дату');
const sortKeys = ['cl', 'type', 'stage', 'amount', 'debt', 'due', 'pay', 'mgr', 'created', 'num', 'rest', 'city', 'cases', 'sum'] as const;
const queryObject = z.object({
  scope: z.enum(['mine', 'all']).default('mine'),
  tab: z.enum(['deal', 'invoices', 'clients', 'today']).default('deal'),
  filters: workflowHomeFiltersSchema.default({}), search: z.string().max(500).default(''),
  sort: z.object({ key: z.enum(sortKeys), dir: z.union([z.literal(1), z.literal(-1)]) }).strict().default({ key: 'pay', dir: 1 }),
  group: z.enum(['', 'region', 'city', 'type', 'mgr', 'stage', 'pay', 'erp']).default(''),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(200).default(100),
  today: date,
  timeZone: z.string().trim().max(64).refine(isValidTimezone, t('Укажите действительный часовой пояс')).optional(),
  mode: z.enum(['table', 'map']).default('table'),
  viewFilters: z.array(z.object({ id: z.string().min(1).max(100), filters: workflowHomeFiltersSchema }).strict()).max(50).default([]),
  revision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
function validateQuery(value: z.infer<typeof queryObject>, context: z.RefinementCtx): void {
  if (value.offset > 0 && !value.revision) context.addIssue({ code: z.ZodIssueCode.custom, path: ['revision'], message: 'Повторная страница требует версии списка' });
  if (new Set(value.viewFilters.map(item => item.id)).size !== value.viewFilters.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['viewFilters'], message: 'Идентификаторы видов должны различаться' });
  }
}
export const workflowHomeQuerySchema = queryObject.superRefine(validateQuery);
export const workflowHomeExportSchema = queryObject.extend({ columns: z.array(z.enum(sortKeys)).min(1).max(14) }).superRefine((value, context) => {
  validateQuery(value, context);
  if (value.tab === 'today') context.addIssue({ code: z.ZodIssueCode.custom, path: ['tab'], message: 'Для этой вкладки выгрузка недоступна' });
  const allowed = COLUMNS[value.tab === 'deal' ? 'case' : value.tab === 'invoices' ? 'invoices' : 'clients'].map(column => column.key);
  if (new Set(value.columns).size !== value.columns.length || value.columns.some(key => !allowed.includes(key))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['columns'], message: 'Выберите столбцы текущей вкладки' });
  }
});
export const workflowHomeNeighborsSchema = queryObject.extend({ caseId: z.number().int().positive().safe() }).superRefine(validateQuery);
export const workflowHomeLinkTargetsSchema = z.object({
  scope: z.enum(['mine', 'all']).default('mine'), partyId: z.number().int().positive().safe(),
  search: z.string().max(200).default(''), offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(200).default(50),
}).strict();
export type WorkflowHomeLinkTargetsQuery = z.infer<typeof workflowHomeLinkTargetsSchema>;
export interface WorkflowHomeLinkTargetsPage {
  rows: Array<{ id: number; title: string; kind: 'deal' | 'contract' }>;
  total: number;
  nextOffset: number | null;
}
export type WorkflowHomeQuery = z.infer<typeof workflowHomeQuerySchema>;
export type WorkflowHomeQueryInput = z.input<typeof workflowHomeQuerySchema>;

export interface WorkflowHomeFacetOption { key: FilterKey; value: string; label: string; count: number; sub?: string }
export interface WorkflowHomeFacetGroup { id: string; title: string; options: WorkflowHomeFacetOption[] }
export interface WorkflowHomeGroup extends WorkflowHomeMoney { key: string; count: number; startIndex: number; nouns: [string, string, string] }
export interface WorkflowHomePage {
  revision: string;
  rows: WorkflowHomeRow[];
  offset: number;
  limit: number;
  total: number;
  unfilteredTotal: number;
  nextOffset: number | null;
  tabCounts: Record<HomeTab, number>;
  tabTotals: Record<HomeTab, number>;
  todayCounts: Record<TodayGroup, number>;
  tabNouns: [string, string, string];
  effectiveFilters: Filters;
  parsed: ParsedSearch | null;
  dict: Omit<SearchDict, 'caseIds'>;
  stages: Record<'deal' | 'contract', WorkflowStage[]>;
  facets: WorkflowHomeFacetGroup[];
  kpis: Kpi[];
  footTotals: WorkflowHomeMoney;
  groups: WorkflowHomeGroup[];
  cities: MapCity[];
  orphanSummary: OrphanSummary | null;
  debtBase: string | null;
  viewCounts: Record<string, number>;
  today: string;
}

const collators = {
  'ru-RU': new Intl.Collator('ru-RU', { numeric: true, sensitivity: 'base' }),
  'en-US': new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' }),
};
const activeCollator = (): Intl.Collator => collators[intlLocale()];

const nouns = (tab: HomeTab, rows: readonly WorkflowHomeRow[], kind?: string | null): [string, string, string] => {
  if (tab === 'deal') return caseNouns(rows as CaseRow[], kind);
  const en = getLocale() === 'en';
  if (tab === 'invoices') return en ? ['invoice', 'invoices', 'invoices'] : ['счёт', 'счёта', 'счетов'];
  if (tab === 'clients') return en ? ['client', 'clients', 'clients'] : ['клиент', 'клиента', 'клиентов'];
  return en ? ['item', 'items', 'items'] : ['дело', 'дела', 'дел'];
};

function distinct(values: Array<string | null | undefined>): string[] {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  const coll = activeCollator();
  return [...counts].sort((a, b) => b[1] - a[1] || coll.compare(a[0], b[0])).map(([value]) => value);
}
function dictionary(snapshot: WorkflowHomeData): SearchDict {
  const stages = [...snapshot.stages.deal, ...snapshot.stages.contract]
    .filter((stage, index, list) => list.findIndex(item => item.key === stage.key) === index);
  return {
    stages: stages.map(({ key, name }) => ({ key, name })),
    types: distinct(snapshot.cases.map(item => item.contractKind)),
    regions: distinct(snapshot.parties.map(item => item.region)), cities: distinct(snapshot.parties.map(item => item.city)),
    managers: distinct(snapshot.cases.flatMap(item => item.assignees.map(person => person.name))),
    caseIds: new Set(snapshot.cases.map(item => item.id)),
  };
}

interface Selection {
  all: HomeRows;
  filtered: WorkflowHomeRow[];
  sorted: WorkflowHomeRow[];
  effective: Filters;
  parsed: ParsedSearch | null;
  dict: SearchDict;
  groups: WorkflowHomeGroup[];
}
function selection(snapshot: WorkflowHomeData, query: WorkflowHomeQuery, userId: number | null): Selection {
  const all = buildRows(snapshot, query.today);
  const dict = dictionary(snapshot);
  const parsed = query.search.trim() ? parseSearch(query.search, dict, query.today) : null;
  const effective = { ...query.filters, ...(parsed?.filters ?? {}) };
  const filtered = (all[query.tab] as WorkflowHomeRow[]).filter(row => matches(row, effective, query.tab, query.today, userId, undefined, query.timeZone));
  const coll = activeCollator();
  if (query.tab === 'today') return { all, filtered, sorted: [...filtered].sort((a, b) => {
    const first = a as TodayItem, second = b as TodayItem;
    return String(first.date).localeCompare(String(second.date)) || coll.compare(first.id, second.id);
  }), effective, parsed, dict, groups: [] };
  const ordered = sortRows(filtered as HomeRow[], query.sort.key, query.sort.dir, query.today);
  if (!query.group) {
    const sorted = [...ordered.filter(row => !isOrphanInvoice(row)), ...ordered.filter(isOrphanInvoice)];
    const firstOrphan = sorted.findIndex(isOrphanInvoice);
    const orphanRows = firstOrphan < 0 ? [] : sorted.slice(firstOrphan);
    const groups = orphanRows.length ? [{ key: t(ORPHAN_GROUP), count: orphanRows.length, startIndex: firstOrphan,
      nouns: nouns(query.tab, orphanRows), ...workflowHomeTotals(orphanRows, all.byCase) }] : [];
    return { all, filtered, sorted, effective, parsed, dict, groups };
  }
  const map = new Map<string, HomeRow[]>();
  for (const row of ordered) {
    const key = groupValue(row, query.group);
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  const owners = invoiceOwners(ordered);
  const grouped = [...map].map(([key, rows]) => ({ key, rows, money: workflowHomeTotals(rows, all.byCase, owners) }))
    .sort((a, b) => b.money.sum - a.money.sum || b.rows.length - a.rows.length || coll.compare(a.key, b.key));
  const groups: WorkflowHomeGroup[] = [];
  const sorted: HomeRow[] = [];
  for (const group of grouped) {
    groups.push({ key: group.key, count: group.rows.length, startIndex: sorted.length, nouns: nouns(query.tab, group.rows), ...group.money });
    for (const row of group.rows) sorted.push(row);
  }
  return { all, filtered, sorted, effective, parsed, dict, groups };
}

function facets(snapshot: WorkflowHomeData, query: WorkflowHomeQuery, selected: Selection, userId: number | null): WorkflowHomeFacetGroup[] {
  const rows = selected.all[query.tab] as WorkflowHomeRow[];
  const rowDates = rows.map(row => !('type' in row) ? { due: null, created: null } : row.type === 'case'
    ? { due: row.nextDue, created: row.c.createdAt } : row.type === 'invoice'
      ? { due: row.inv.dueAt, created: row.inv.issuedAt } : { due: row.nextDue, created: null });
  const bases = new Map<FilterKey, WorkflowHomeRow[]>();
  const base = (key: FilterKey): WorkflowHomeRow[] => {
    let value = bases.get(key);
    if (!value) { value = rows.filter(row => matches(row, selected.effective, query.tab, query.today, userId, key, query.timeZone)); bases.set(key, value); }
    return value;
  };
  const option = (key: FilterKey, value: string, label: string, sub?: string): WorkflowHomeFacetOption => ({
    key, value, label, ...(sub ? { sub } : {}), count: base(key).filter(row => matches(row, { [key]: value }, query.tab, query.today, userId, undefined, query.timeZone)).length,
  });
  const keep = (item: WorkflowHomeFacetOption): boolean => item.count > 0 || query.filters[item.key] === item.value;
  const result: WorkflowHomeFacetGroup[] = [];
  const add = (id: string, title: string, options: WorkflowHomeFacetOption[]): void => {
    const allowed = options.filter(item => TAB_FILTERS[query.tab].includes(item.key) && keep(item));
    if (allowed.length) result.push({ id, title, options: allowed });
  };
  const stages = selected.effective.kind ? snapshot.stages[selected.effective.kind as 'deal' | 'contract'] : [...snapshot.stages.deal, ...snapshot.stages.contract]
    .filter((stage, index, list) => list.findIndex(item => item.key === stage.key) === index);
  add('due', query.tab === 'clients' ? t('Ближайший срок') : t('Срок оплаты'), [
    ...DUE_FIXED.map(([value, label]) => [value, t(label)] as [string, string]),
    ...monthOptions(rowDates.map(item => item.due), query.today, 1, 4),
    ['none', t('Без срока')] as [string, string],
  ].map(([value, label]) => option('due', value, label)));
  add('created', query.tab === 'invoices' ? t('Дата счёта') : t('Дата сделки'), [
    ['30', t('За 30 дней')] as [string, string],
    ...monthOptions(rowDates.map(item => item.created), query.today, -1, 3, query.timeZone),
  ].map(([value, label]) => option('created', value, label)));
  add('kind', t('Запись'), KIND_OPTIONS.map(([value, label]) => option('kind', value, t(label))));
  add('stage', t('Этап'), [
    ...LIFE_OPTIONS.map(([value, label]) => option('life', value, t(label))),
    ...stages.map(stage => option('stage', stage.key, stage.name)),
  ]);
  add('type', t('Тип договора'), selected.dict.types.slice(0, 16).map(value => option('type', value, value)));
  const home = selected.dict.regions[0];
  const inHome = new Set(snapshot.parties.filter(item => item.region === home).map(item => item.city).filter(Boolean));
  const cities = selected.dict.cities.slice(0, 24);
  const homeCities = [...(home ? [option('region', home, t('вся'))] : []), ...cities.filter(city => inHome.has(city)).map(city => option('city', city, city))].filter(keep);
  const otherCities = cities.filter(city => !inHome.has(city)).map(city => option('city', city, city)).filter(keep);
  if (home && homeCities[0]) homeCities[0].sub = home;
  if (home && homeCities.length && otherCities[0]) otherCities[0].sub = t('Другие');
  add('place', t('Регион'), [...homeCities, ...otherCities]);
  add('mgr', t('Менеджер'), [option('mgr', 'me', t('Мои')), ...selected.dict.managers.slice(0, 12).map(value => option('mgr', value, value))]);
  add('pay', t('Оплата'), payOptions(query.tab).map(([value, label]) => option('pay', value, label)));
  return result;
}

/** A full authorized/redacted projection must be supplied; slicing happens only here. */
export function buildWorkflowHomePage(snapshot: WorkflowHomeData, query: WorkflowHomeQuery, userId: number | null): Omit<WorkflowHomePage, 'revision'> {
  const selected = selection(snapshot, query, userId);
  const filtered = (tab: HomeTab, filters: Filters) => (selected.all[tab] as WorkflowHomeRow[]).filter(row => matches(row, filters, tab, query.today, userId, undefined, query.timeZone));
  const tabCounts = Object.fromEntries(TAB_LABELS.map(([tab]) => [tab, filtered(tab, selected.effective).length])) as Record<HomeTab, number>;
  const tabTotals = Object.fromEntries(TAB_LABELS.map(([tab]) => [tab, selected.all[tab].length])) as Record<HomeTab, number>;
  const { caseIds: _caseIds, ...dict } = selected.dict;
  const next = query.offset + query.limit;
  const viewCounts = Object.fromEntries([...BUILT_IN_VIEWS, ...query.viewFilters].map(view => [view.id, filtered(query.tab, view.filters).length]));
  return {
    rows: selected.sorted.slice(query.offset, next), offset: query.offset, limit: query.limit,
    total: selected.sorted.length, unfilteredTotal: tabTotals[query.tab], nextOffset: next < selected.sorted.length ? next : null,
    tabCounts, tabTotals,
    todayCounts: Object.fromEntries(['overdue', 'soon', 'plan', 'call'].map(group => [group, filtered('today', selected.effective).filter(row => (row as TodayItem).group === group).length])) as Record<TodayGroup, number>,
    tabNouns: nouns(query.tab, selected.filtered.length ? selected.filtered : selected.all[query.tab], selected.effective.kind), effectiveFilters: selected.effective,
    parsed: selected.parsed, dict, stages: snapshot.stages, facets: facets(snapshot, query, selected, userId),
    kpis: buildKpis(query.tab, selected.filtered, selected.all, selected.effective, query.today, query.timeZone),
    footTotals: query.tab === 'today' ? { sum: 0, debt: 0 } : workflowHomeTotals(selected.filtered as HomeRow[], selected.all.byCase),
    groups: selected.groups, cities: query.mode === 'map' && query.tab !== 'today' ? citiesOf(selected.filtered as HomeRow[], selected.all.byCase) : [],
    orphanSummary: orphanSummary(selected.all.invoices), debtBase: debtNotes(query.tab, selected.all),
    viewCounts, today: query.today,
  };
}

export function selectWorkflowHomeRows(snapshot: WorkflowHomeData, query: WorkflowHomeQuery, userId: number | null): WorkflowHomeRow[] {
  return selection(snapshot, query, userId).sorted;
}

/** The source values remain text in spreadsheet applications; numeric amounts stay numeric. */
function safeCsvText(value: string | number | null): string | number | null {
  return typeof value === 'string' && /^[\s\u0000-\u001f]*[=+@-]/.test(value) ? `'${value}` : value;
}
export function buildWorkflowHomeCsv(snapshot: WorkflowHomeData, query: WorkflowHomeQuery, columns: readonly string[], userId: number | null): { csv: string; count: number } {
  if (query.tab === 'today') throw new Error(t('Для этой вкладки выгрузка недоступна'));
  const kind = query.tab === 'deal' ? 'case' : query.tab;
  const allowed = COLUMNS[kind];
  if (!columns.length || columns.length > allowed.length || new Set(columns).size !== columns.length || columns.some(key => !allowed.some(column => column.key === key))) {
    throw new Error(t('Выберите столбцы текущей вкладки'));
  }
  const selected = selection(snapshot, query, userId);
  const rows = selected.sorted as HomeRow[];
  const owners = invoiceOwners(rows);
  // Для сложения в Excel долг общего договора попадает только в одну строку
  // полной отфильтрованной выборки. Владелец тот же, что на карте и в группах.
  const amountsFor = (row: HomeRow, key: string) => {
    if (row.type !== 'case' || key !== 'debt') return moneyCells(row, key);
    const total = workflowHomeTotals([row], selected.all.byCase, owners);
    const parts = total.currencies ?? [{ currency: 'RUB', debt: total.debt }];
    return parts.filter(part => part.debt >= 0.5).map(part => ({ currency: part.currency, value: part.debt }));
  };
  // В одной колонке Excel только одна валюта. Ограничиваем ширину файла
  // при повреждённом справочнике, сохраняя редкие валюты в текстовой ячейке.
  const layout = columns.map(key => {
    const label = t(allowed.find(column => column.key === key)!.label);
    if (!['amount', 'sum', 'debt', 'rest'].includes(key)) {
      return { header: [label], cells: (row: HomeRow) => [exportCell(row, key, query.timeZone)] };
    }
    const cells = new Map(rows.map(row => [row, amountsFor(row, key)]));
    const codes = [...new Set([...cells.values()].flatMap(values => values.map(part => part.currency)))].sort();
    if (!codes.length) return { header: [label], cells: () => [null] };
    if (codes.length > 16) return { header: [label], cells: (row: HomeRow) => [
      cells.get(row)!.map(part => `${part.value} ${part.currency === 'без валюты' ? t('без валюты') : part.currency}`).join(' · '),
    ] };
    return {
      header: codes.map(code => `${label}, ${code === 'RUB' ? '₽' : code === 'без валюты' ? t('без валюты') : code}`),
      cells: (row: HomeRow) => codes.map(code => cells.get(row)!.find(part => part.currency === code)?.value ?? null),
    };
  });
  const header = layout.flatMap(column => column.header);
  if (kind === 'case') header.splice(1, 0, t('Номер в ERP'));
  if (kind === 'clients') header.splice(1, 0, t('ИНН'));
  const lines = rows.map(row => {
    const line: Array<string | number | null> = layout.flatMap<string | number | null>(column => column.cells(row));
    if (row.type === 'case') line.splice(1, 0, row.id);
    if (row.type === 'client') line.splice(1, 0, row.party.inn ?? '');
    return line.map(safeCsvText);
  });
  return { csv: toCsv(header, lines), count: rows.length };
}

export function workflowHomeNeighbors(snapshot: WorkflowHomeData, query: WorkflowHomeQuery, caseId: number, userId: number | null): { previousId: number | null; nextId: number | null; total: number; position: number | null } {
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const row of selectWorkflowHomeRows(snapshot, query, userId)) {
    const id = !('type' in row) ? row.caseId : row.type === 'case' ? row.id : row.type === 'invoice' ? row.c?.id : null;
    if (id != null && !seen.has(id)) { seen.add(id); ids.push(id); }
  }
  const index = ids.indexOf(caseId);
  return { previousId: index > 0 ? ids[index - 1]! : null, nextId: index >= 0 && index + 1 < ids.length ? ids[index + 1]! : null, total: ids.length, position: index < 0 ? null : index };
}
