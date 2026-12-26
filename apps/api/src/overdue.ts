// «Просрочено» — одно определение на весь сервер.
//
// Задача просрочена, когда открыта и день её срока уже прошёл: срок раньше
// начала сегодняшнего дня (пояс — dayTimeZone). Задача со сроком сегодня в
// 09:00 в 23:50 — ещё «Сегодня», а не «Просрочено».
//
// Было (жучки №150, №191): плитка «Обзора» и раздел «Задачи» считали по началу
// дня, а «Мой день», отчёт разработчика и аналитика проектов — по текущей
// минуте. Одна и та же задача вечером была просроченной в одном месте и
// сегодняшней в соседнем: «Просрочено — мои» = 5 против 2 на том же экране.
// «Открыта» — см. record-open.ts.

import { resolveUserTimeZone, zonedDayStart } from '@avateam/shared';
import { clientTimeZone } from './client-timezone.js';
import { accountTimezone } from './metamodel.js';

/**
 * Пояс «сегодня» для всех срезов сразу: организации, а если она на умолчании
 * UTC — браузера из запроса, как в интерфейсе. Без запроса (MCP, фон) — пояс
 * организации. Было: при неустановленном поясе граница дня шла по UTC, и в
 * Якутске «сегодня» кончалось в 09:00 (жучки №204, №210).
 */
export async function dayTimeZone(): Promise<string> {
  return resolveUserTimeZone({ personal: null, organization: await accountTimezone(), client: clientTimeZone() });
}

/** Граница просрочки: срок раньше этого момента — просрочен. */
export async function overdueBefore(now: Date = new Date()): Promise<Date> {
  return zonedDayStart(now, await dayTimeZone());
}
