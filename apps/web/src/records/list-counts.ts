// Счётчики списка записей: что считает сервер и как это подписать.
//
// Пресет «Активные / Все / Архив» считался в браузере по загруженным строкам.
// Список догружает не больше 2000 записей, поэтому «570 из 2000 / 29 990»
// означало «активных среди первых двух тысяч», а не в базе, и при той же
// выборке через минуту становилось «399 из 1800» — пока догрузка не дошла до
// конца (жучки №133, №137). Теперь пресет — часть запроса к серверу
// (спец-поле lifeState, apps/api/src/record-open.ts), а числа по пресетам
// приходят одним запросом /records/counts.

import type { FilterGroup } from '../api';
import type { LifePreset } from './list-model';
import { t, tp } from '@/i18n';

/** Условие пресета для сервера; «Все» — без условия. */
export function lifeStateGroup(preset: LifePreset): FilterGroup | null {
  if (preset === 'all') return null;
  return {
    logic: 'AND',
    items: [{ field: 'lifeState', op: 'eq', value: preset === 'open' ? 'open' : 'done' }],
  };
}

/** Корзины для /records/counts: активные и архив; «Все» — это total ответа. */
export const LIFE_BUCKETS: Readonly<Record<'open' | 'done', FilterGroup>> = {
  open: { logic: 'AND', items: [{ field: 'lifeState', op: 'eq', value: 'open' }] },
  done: { logic: 'AND', items: [{ field: 'lifeState', op: 'eq', value: 'done' }] },
};

/** Сколько записей в каждом пресете при текущих фильтрах (цифры сервера). */
export type PresetCounts = Readonly<Record<LifePreset, number>>;

export function presetCountsOf(res: { total: number; counts: Record<string, number | undefined> }): PresetCounts {
  return { open: res.counts.open ?? 0, archive: res.counts.done ?? 0, all: res.total };
}

export interface CountLabelInput {
  /** Идёт первая загрузка, строк ещё нет. */
  loading: boolean;
  /** Строк после фильтров панели инструментов (они работают по загруженному). */
  shown: number;
  /** Загружено строк. */
  loaded: number;
  /** Сколько подходит под запрос с пресетом — цифра сервера. */
  total: number;
  preset: LifePreset;
  /** Числа по пресетам; null — не пришли (тогда о скрытых пресетом молчим, а не врём). */
  presets: PresetCounts | null;
}

/**
 * Счётчик в шапке списка.
 *
 *   «4980 из 29990» — активных по всей базе из всех при тех же фильтрах;
 *   «12 из 2000 / 4980» — фильтры панели инструментов сузили загруженное.
 */
export function listCountLabel(o: CountLabelInput): string {
  if (o.loading && o.loaded === 0) return '…';
  if (o.shown !== o.loaded) {
    return o.total > o.loaded
      ? t('{v0} из {v1} / {v2}', { v0: o.shown, v1: o.loaded, v2: o.total })
      : t('{v0} из {v1}', { v0: o.shown, v1: o.loaded });
  }
  const all = o.presets?.all;
  const hiddenByPreset = o.preset !== 'all' && all != null && all > o.total;
  return hiddenByPreset ? t('{v0} из {v1}', { v0: o.total, v1: all }) : String(o.total);
}

/** «запись / записи / записей» / «record / records» для числа. */
export function recordsWord(n: number): string {
  return tp(n, ['запись', 'записи', 'записей'], ['record', 'records']);
}

export interface FooterInput {
  shown: number;
  loaded: number;
  total: number;
  truncated: boolean;
  preset: LifePreset;
  presets: PresetCounts | null;
}

/**
 * Итог под списком.
 *
 * Писал «Показаны все записи: 830» под отфильтрованными 63 — длину загруженного,
 * а не показанного (жучок №169). Теперь — сколько на экране и из скольких.
 */
export function listFooterText(o: FooterInput): string {
  if (o.truncated) {
    return t('Показаны первые {v0} из {v1} — уточните фильтр, чтобы увидеть остальные.', { v0: o.loaded, v1: o.total });
  }
  if (o.shown !== o.loaded) {
    return t('Показано {v0} из {v1} — остальные скрыты фильтрами над списком.', { v0: o.shown, v1: o.loaded });
  }
  const all = o.presets?.all;
  if (o.preset !== 'all' && all != null && all > o.total) {
    const lead = o.total === 1 ? t('Показана') : t('Показаны все');
    return t('{v0} {v1} {v2} (из {v3}).', { v0: lead, v1: o.total, v2: recordsWord(o.total), v3: all });
  }
  return t('Показаны все записи: {v0}.', { v0: o.total });
}
