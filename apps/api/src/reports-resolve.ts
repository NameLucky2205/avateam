// Разрешение ссылки отчёта на сохранённую метрику.
//
// Живёт отдельным модулем СПЕЦИАЛЬНО: reports.ts не должен знать про
// справочник метрик, а report-metrics.ts берёт из reports.ts схему метрики —
// прямая связь в обе стороны дала бы циклический импорт. Здесь же сходятся
// оба, и вызывается это на границе HTTP (server.ts), до всякой агрегации.
import { t } from '@avateam/shared';
import type { ReportConfig } from './reports.js';
import type { Role } from './auth/sessions.js';
import { getReportMetric } from './report-metrics.js';

/** Непустая группа Filter DSL либо undefined (пустую в И подмешивать незачем). */
function nonEmptyFilter(f: unknown): unknown | undefined {
  if (!f || typeof f !== 'object') return undefined;
  const items = (f as { items?: unknown }).items;
  return Array.isArray(items) && items.length > 0 ? f : undefined;
}

/**
 * Подставить в конфиг агрегат и фильтр сохранённой метрики.
 *
 * Фильтр метрики применяется ДОПОЛНИТЕЛЬНО к фильтру отчёта (логическое И):
 * «выигранные сделки» остаются выигранными и внутри отчёта за квартал.
 * Удалённая метрика — ошибка, а не тихий откат к config.metric: молчаливый
 * откат показал бы другие цифры под прежним названием отчёта.
 */
export async function resolveReportConfig(config: ReportConfig, role: Role = 'member'): Promise<ReportConfig> {
  if (config.metricId == null) return config;

  const def = await getReportMetric(config.metricId, role);
  if (!def) {
    throw Object.assign(
      new Error('Сохранённая метрика не найдена — возможно, её удалили'),
      { status: 400 }
    );
  }
  if (def.objectTypeKey != null && def.objectTypeKey !== config.objectTypeKey) {
    throw Object.assign(
      new Error(t('Сохранённая метрика относится к другому типу объекта')),
      { status: 400 }
    );
  }

  const own = nonEmptyFilter(config.filter);
  const fromMetric = nonEmptyFilter(def.filter);
  const both = [own, fromMetric].filter((f): f is object => f !== undefined);
  const filter = both.length === 0 ? undefined
    : both.length === 1 ? both[0]
      : { logic: 'AND', items: both };

  const next: ReportConfig = { ...config, metric: def.metric };
  if (filter === undefined) delete next.filter;
  else next.filter = filter;
  return next;
}
