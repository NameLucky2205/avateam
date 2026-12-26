/**
 * Ширина левой панели (папки почты, фильтры, хроника).
 *
 * Было жёстко 208 px: «Входящие» с двумя счётчиками превращались во «Вход…»,
 * «Отправленные» — в «Отправленн…», и расширить панель было нечем (жучок
 * владельца 09.12.2026). Теперь ширину тянут за правую границу и она
 * запоминается между сеансами.
 */
import { clampWidth, parseWidth, type PanelWidthSpec } from '../composables/useResizableWidth';

export const RAIL_WIDTH_KEY = 'avateam:leftRail:width';
export const RAIL_WIDTH_MIN = 200;
export const RAIL_WIDTH_MAX = 480;
export const RAIL_WIDTH_DEFAULT = 256;

export const RAIL_WIDTH_SPEC: PanelWidthSpec = {
  key: RAIL_WIDTH_KEY, min: RAIL_WIDTH_MIN, max: RAIL_WIDTH_MAX, fallback: RAIL_WIDTH_DEFAULT,
};

export function clampRailWidth(px: number): number {
  return clampWidth(RAIL_WIDTH_SPEC, px);
}

/** Сохранённое значение из localStorage; мусор и пустое — ширина по умолчанию. */
export function parseRailWidth(raw: string | null): number {
  return parseWidth(RAIL_WIDTH_SPEC, raw);
}
