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
    return `${o.shown} из ${o.loaded}${o.total > o.loaded ? ` / ${o.total}` : ''}`;
  }
  const all = o.presets?.all;
  const hiddenByPreset = o.preset !== 'all' && all != null && all > o.total;
  return hiddenByPreset ? `${o.total} из ${all}` : String(o.total);
}

/** «запись / записи / записей» для числа. */
export function recordsWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 'запись';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return 'записи';
  return 'записей';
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
    return `Показаны первые ${o.loaded} из ${o.total} — уточните фильтр, чтобы увидеть остальные.`;
  }
  if (o.shown !== o.loaded) {
    return `Показано ${o.shown} из ${o.loaded} — остальные скрыты фильтрами над списком.`;
  }
  const all = o.presets?.all;
  if (o.preset !== 'all' && all != null && all > o.total) {
    const lead = o.total === 1 ? 'Показана' : 'Показаны все';
    return `${lead} ${o.total} ${recordsWord(o.total)} (из ${all}).`;
  }
  return `Показаны все записи: ${o.total}.`;
}
