/** Для старых воронок без настройки исхода учитываем системные ключи. */
function outcomeSql(alias: 's' | 'fs'): string {
  return `COALESCE(${alias}.outcome, CASE WHEN ${alias}.key IN ('won', 'lost') THEN ${alias}.key END)`;
}

/** Прогноз строится только по рабочим этапам. Дубли исключаются отдельно по записи. */
export function dealOpenSql(alias: 's' | 'fs'): string {
  return `(${alias}.active IS TRUE AND ${outcomeSql(alias)} IS NULL)`;
}

export const DEAL_OPEN_SQL = dealOpenSql('s');
export const DEAL_OUTCOME_SQL = outcomeSql('s');
