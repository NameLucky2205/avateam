// Сборка собственного БДР (GitLab #208): факт из 1С, статьи плана счетов 1С и
// план владельца из AVATEAM. «Сегодня» — по поясу организации: от него зависит,
// какие месяцы года уже наступили и какой из них текущий (кэш на 5 минут).

import { t } from '@avateam/shared';
import { accountTimezone } from '../metamodel.js';
import { ONEC_NOT_CONFIGURED_MESSAGE } from '../integrations/onec-documents.js';
import { bdrArticles, bdrFact } from './bdr-fact.js';
import { bdrPlan } from './bdr-plan.js';
import { buildBdr, type BdrArticle, type BdrReport } from './bdr-model.js';

export async function localToday(): Promise<{ year: number; month: number }> {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: await accountTimezone(), year: 'numeric', month: 'numeric',
  }).formatToParts(new Date());
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: pick('year'), month: pick('month') };
}

/** Сегодняшний день по поясу организации, ГГГГ-ММ-ДД: от него считаются сроки и давность долгов. */
export async function localDay(): Promise<string> {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: await accountTimezone(), year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

export async function bdrReport(accountId: number, year: number | null, fresh: boolean): Promise<BdrReport> {
  const today = await localToday();
  const y = year ?? today.year;
  let articlesError: string | null = null;
  // План счетов — раньше факта: по нему проводки делятся на доходы и расходы.
  // При принудительном обновлении перечитываем актуальный план счетов вместе с проводками (#577).
  const articles = await bdrArticles(accountId, { fresh }).catch((e: unknown): Map<string, BdrArticle> => {
    const msg = e instanceof Error ? e.message : t('ошибка');
    articlesError = msg === ONEC_NOT_CONFIGURED_MESSAGE
      ? t('Подключение к 1С не настроено')
      : t('Статьи плана счетов из 1С не получены: {v0}', { v0: msg });
    return new Map();
  });
  const [fact, plan] = await Promise.all([bdrFact(accountId, y, today, articles, { fresh }), bdrPlan(y)]);
  const factError = [...new Set([fact.error, articlesError].filter(Boolean))].join('. ') || null;
  return buildBdr({ year: y, fact: fact.months, plan, articles, factError });
}
