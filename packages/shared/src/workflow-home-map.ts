/**
 * Карта клиентов на входном экране: кружок на город, размер по сумме либо числу строк, цвет по
 * худшему состоянию оплаты. Координаты — из адреса DaData, без внешних тайлов:
 * сетка широт и долгот и Лена для ориентира, как в макете.
 */
import { i18n, t } from './i18n/core.js';
import { PAY_RANK, type InvoicesByCase, type HomeRow, type PayState } from './workflow-home-model.js';

import { invoiceOwners, workflowHomeTotals, type WorkflowHomeMoney } from './workflow-home-money.js';

export interface MapCity extends WorkflowHomeMoney {
  city: string;
  region: string | null;
  lat: number | null;
  lon: number | null;
  n: number;
  worst: PayState;
  /** Город с координатами, но далеко от остальных: в списке, на карте — нет. */
  offMap: boolean;
}

export const NO_CITY = i18n('Город не указан');

/** Локализованная подпись города (sentinel NO_CITY сохраняется в данных для сравнения в UI). */
export function cityDisplayLabel(city: string): string {
  return city === NO_CITY ? t(NO_CITY) : city;
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** Города из строк вкладки. Координаты города — среднее по его клиентам, у которых они есть. */
export function citiesOf(rows: HomeRow[], byCase?: InvoicesByCase): MapCity[] {
  const owners = invoiceOwners(rows);
  const byCity = new Map<string, MapCity & { members: HomeRow[]; points: Map<number, [number, number]> }>();
  for (const row of rows) {
    const name = row.party?.city ?? NO_CITY;
    let item = byCity.get(name);
    if (!item) byCity.set(name, item = { city: name, region: row.party?.region ?? null, lat: null, lon: null, n: 0, sum: 0, debt: 0, worst: 'paid', offMap: false, members: [], points: new Map() });
    const state = row.type === 'client' ? row.worst : row.pay;
    item.members.push(row);
    item.n += 1;
    if (item.n === 1 || PAY_RANK[state] < PAY_RANK[item.worst]) item.worst = state;
    if (row.party && row.party.lat != null && row.party.lon != null && name !== NO_CITY) item.points.set(row.party.id, [row.party.lat, row.party.lon]);
  }
  const cities = [...byCity.values()].map(({ points, members, ...item }) => {
    if (points.size) {
      const list = [...points.values()];
      item.lat = list.reduce((s, p) => s + p[0], 0) / list.length;
      item.lon = list.reduce((s, p) => s + p[1], 0) / list.length;
    }
    return { ...item, ...workflowHomeTotals(members, byCase, owners) };
  });
  const placed = cities.filter(item => item.lat != null && item.lon != null);
  if (placed.length) {
    const midLat = median(placed.map(item => item.lat!)), midLon = median(placed.map(item => item.lon!));
    // Москва рядом с Якутией растянула бы карту на полстраны: такие города — списком.
    for (const item of placed) item.offMap = Math.abs(item.lat! - midLat) > 15 || Math.abs(item.lon! - midLon) > 30;
  }
  const mixed = hasMultipleCurrencies(cities);
  return cities.sort((a, b) => mixed ? b.n - a.n : cityValue(b, 'debt') - cityValue(a, 'debt') || cityValue(b, 'sum') - cityValue(a, 'sum') || b.n - a.n);
}

/** Лена от истока до дельты: ориентир, по которому в Якутии узнают карту. */
const LENA: Array<[number, number]> = [
  [53.9, 108.1], [56.8, 105.8], [57.8, 108.1], [59.5, 112.6], [60.7, 114.9], [60.4, 120.4],
  [61.5, 129.1], [62.0, 129.7], [63.9, 127.5], [66.8, 123.4], [70.7, 127.4], [72.4, 126.8],
];

export interface MapLayout {
  width: number;
  height: number;
  bubbles: Array<MapCity & { x: number; y: number; r: number; label: boolean }>;
  parallels: Array<{ y: number; label: string }>;
  meridians: Array<{ x: number; label: string }>;
  river: string;
  riverLabel: { x: number; y: number } | null;
  regionLabel: { x: number; y: number } | null;
}

/** Сколько городов подписывать: остальные кружки без подписи, имя — во всплывающей подсказке и в списке справа. */
const LABELLED = 14;

function cityValue(city: MapCity, field: 'sum' | 'debt'): number {
  return city.currencies?.[0]?.[field] ?? city[field];
}
export function hasMultipleCurrencies(cities: MapCity[]): boolean {
  const codes = new Set(cities.flatMap(city => city.currencies?.map(part => part.currency) ?? ['RUB']));
  return codes.size > 1 || codes.has('без валюты');
}

export function layoutMap(cities: MapCity[], width = 700, height = 520): MapLayout {
  const onMap = cities.filter(item => item.lat != null && item.lon != null && !item.offMap);
  const empty: MapLayout = { width, height, bubbles: [], parallels: [], meridians: [], river: '', riverLabel: null, regionLabel: null };
  if (!onMap.length) return empty;
  let south = Math.min(...onMap.map(item => item.lat!)) - 1.5, north = Math.max(...onMap.map(item => item.lat!)) + 1.5;
  let west = Math.min(...onMap.map(item => item.lon!)) - 3, east = Math.max(...onMap.map(item => item.lon!)) + 3;
  // Один-два города не должны превращаться в карту двора.
  if (north - south < 8) { const mid = (north + south) / 2; south = mid - 4; north = mid + 4; }
  if (east - west < 16) { const mid = (east + west) / 2; west = mid - 8; east = mid + 8; }
  const k = Math.cos(((north + south) / 2) * Math.PI / 180);
  const pad = 26;
  const scale = Math.min((width - pad * 2) / ((east - west) * k), (height - pad * 2) / (north - south));
  const cx = (west + east) / 2, cy = (north + south) / 2;
  const x = (lon: number) => width / 2 + (lon - cx) * k * scale;
  const y = (lat: number) => height / 2 - (lat - cy) * scale;
  const latMin = cy - (height / 2) / scale, latMax = cy + (height / 2) / scale;
  const lonMin = cx - (width / 2) / (k * scale), lonMax = cx + (width / 2) / (k * scale);

  const parallels: MapLayout['parallels'] = [];
  for (let lat = Math.ceil(latMin / 5) * 5; lat <= latMax; lat += 5) parallels.push({ y: y(lat), label: t('{lat}° с. ш.', { lat }) });
  const meridians: MapLayout['meridians'] = [];
  for (let lon = Math.ceil(lonMin / 10) * 10; lon <= lonMax; lon += 10) meridians.push({ x: x(lon), label: t('{lon}° в. д.', { lon }) });

  const mixed = hasMultipleCurrencies(cities);
  const weight = (city: MapCity) => mixed ? city.n : Math.max(0, cityValue(city, 'sum'));
  const maxSum = Math.max(...onMap.map(weight));
  const labelled = new Set([...onMap].sort((a, b) => weight(b) - weight(a) || b.n - a.n).slice(0, LABELLED).map(item => item.city));
  const bubbles = onMap.map(item => ({
    ...item, x: x(item.lon!), y: y(item.lat!),
    // Площадь кружка растёт с суммой, но самый крупный город не закрывает соседей.
    r: 7 + 20 * Math.sqrt(maxSum > 0 ? weight(item) / maxSum : 0),
    label: labelled.has(item.city),
  })).sort((a, b) => b.r - a.r);

  const inside = (lat: number, lon: number) => lat >= latMin && lat <= latMax && lon >= lonMin && lon <= lonMax;
  const river = LENA.map(([lat, lon]) => `${x(lon).toFixed(1)},${y(lat).toFixed(1)}`).join(' ');
  const riverAt = LENA.find(([lat, lon]) => lat > 60 && lat < 61 && inside(lat, lon));
  return {
    width, height, bubbles, parallels, meridians,
    river: LENA.some(([lat, lon]) => inside(lat, lon)) ? river : '',
    riverLabel: riverAt ? { x: x(riverAt[1]) + 8, y: y(riverAt[0]) + 18 } : null,
    regionLabel: inside(66.5, 127) ? { x: x(127), y: y(66.5) } : null,
  };
}
