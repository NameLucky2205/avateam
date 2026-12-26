// Источники БДР в 1С: что из УНФ вообще можно читать для бюджета доходов и
// расходов. Отчёт строится в самой AVATEAM по данным 1С (не в ПланФакте), а имена
// регистров и их поля зависят от версии УНФ и от того, что администратор базы
// включил в стандартный интерфейс OData. Поэтому первым шагом — спросить у базы,
// а не угадывать: список опубликованного и поля одной строки, без сумм.

import { onecReaderFor, getOnecConnectionStatus } from '../integrations/onec-documents.js';
import type { OnecReader } from '../integrations/onec.js';

export type BdrSourceGroup = 'income_expense' | 'money' | 'budget' | 'analytics';

export interface BdrSource {
  name: string;
  group: BdrSourceGroup;
  /** Поля одной строки; null — набор пуст за период; undefined — не запрашивали. */
  fields?: string[] | null;
  error?: string;
}

export interface BdrSourcesReport {
  configured: boolean;
  status: string;
  published: number;
  sources: BdrSource[];
  /** Чего не хватает для БДР — человеческим языком, что включить в публикации 1С. */
  missing: string[];
  checkedAt: string;
}

const GROUP_RULES: Array<{ group: BdrSourceGroup; re: RegExp }> = [
  { group: 'budget', re: /Бюджет|Прогноз|Сценари|Планировани/ },
  // Регистр бухгалтерии — проводки: из них БДР берёт затраты 20, 25, 26 до закрытия месяца.
  { group: 'income_expense', re: /^AccountingRegister_|Доход|Расход(?!ная|Со|Из)|ФинансовыйРезультат|Прибыл|Убыт/ },
  { group: 'money', re: /ДенежныеСредства|ДвиженияДенежных|Касс/ },
  { group: 'analytics', re: /^ChartOfAccounts_|Статьи|НаправленияДеятельности|СтруктурныеЕдиницы|Подразделения/ },
];
/** Документы движения денег (РасходСоСчета и т. п.) уже читает импорт — для БДР нужны регистры. */
const SAMPLED = /^(AccumulationRegister|AccountingRegister|ChartOfAccounts)_|^Catalog_Статьи|^Document_Бюджет/;
const MAX_SAMPLES = 20;

/** Разложить опубликованные имена по группам БДР; прочее отбросить. */
export function classifyBdrSources(names: readonly string[]): BdrSource[] {
  return names.flatMap((name) => {
    const rule = GROUP_RULES.find((r) => r.re.test(name));
    return rule ? [{ name, group: rule.group }] : [];
  });
}

/** Чего не хватает: без регистра доходов и расходов факт БДР не построить. */
export function missingForBdr(sources: readonly BdrSource[]): string[] {
  const has = (group: BdrSourceGroup, kind: RegExp) =>
    sources.some((s) => s.group === group && kind.test(s.name));
  const out: string[] = [];
  if (!has('income_expense', /^(AccumulationRegister|AccountingRegister)_/)) {
    out.push('регистр доходов и расходов — без него нет факта БДР');
  }
  // Справочник статей может зваться и «…ДоходыИРасходы» — тогда он в группе доходов.
  if (!has('analytics', /^(ChartOfAccounts|Catalog)_/) && !has('income_expense', /^Catalog_/)) {
    out.push('статьи доходов и расходов (справочник или план счетов)');
  }
  if (!has('money', /^AccumulationRegister_/)) out.push('регистр денежных средств — остатки и движение денег');
  return out;
}

function currentMonth(now: Date): { from: Date; to: Date } {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59));
  return { from, to };
}

/** Опросить 1С: что опубликовано и какие поля у нужных для БДР наборов. */
export async function bdrSourcesFromOnec(
  accountId: number,
  env: Record<string, string | undefined> = process.env,
  readerFor: (accountId: number) => OnecReader = (id) => onecReaderFor(id, env),
  now: Date = new Date(),
): Promise<BdrSourcesReport> {
  const status = getOnecConnectionStatus(accountId, env);
  const checkedAt = now.toISOString();
  if (!status.configured) {
    return { configured: false, status: status.status, published: 0, sources: [], missing: [], checkedAt };
  }
  const reader = readerFor(accountId);
  const names = await reader.publishedEntitySets();
  const published = new Set(names);
  const period = currentMonth(now);
  const sources = classifyBdrSources(names);
  let sampled = 0;
  const withFields: BdrSource[] = [];
  for (const source of sources) {
    if (!SAMPLED.test(source.name) || sampled >= MAX_SAMPLES) { withFields.push(source); continue; }
    sampled += 1;
    try {
      withFields.push({ ...source, fields: await reader.sampleFields(source.name, published, period) });
    } catch (e) {
      withFields.push({ ...source, error: e instanceof Error ? e.message : 'ошибка чтения' });
    }
  }
  return {
    configured: true, status: status.status, published: names.length,
    sources: withFields, missing: missingForBdr(withFields), checkedAt,
  };
}
