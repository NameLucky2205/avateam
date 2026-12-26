// Пояс браузера на время запроса.
//
// Интерфейс показывает время в поясе браузера, когда у человека нет личного, а
// организация осталась на умолчании UTC (жучок №106). Сервер этого пояса не
// знал и считал по UTC: быстрая задача без даты получала срок «завтра 08:59»
// (№210), ассистент называл сроки на день раньше (№204), CSV писал время по UTC
// (№206). Клиент присылает пояс заголовком, сервер держит его в контексте
// запроса — так его видит любой код без протаскивания через параметры.
//
// Заголовок — ввод клиента: пояс, которого платформа не знает, отбрасываем, и
// он ничего не решает сам — личный пояс и настроенная организация главнее
// (resolveUserTimeZone).

import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';
import { isValidTimezone } from '@avateam/shared';

export const CLIENT_TIMEZONE_HEADER = 'x-time-zone';
const MAX_ZONE_LENGTH = 64;

const als = new AsyncLocalStorage<{ timeZone: string }>();

/** Только имена IANA («Asia/Yakutsk», «UTC»), без смещений вида «+05:30». */
const IANA_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
/*
 * Разобранные заголовки — с потолком: Intl принимает имя в любом регистре, и
 * без нормализации перебор «asia/yakutsk», «ASIA/Yakutsk»… раздувал бы кэши
 * форматтеров. Храним каноническое имя, которое называет сама платформа.
 */
const MAX_CACHED = 256;
const accepted = new Map<string, string | null>();

function canonicalZone(zone: string): string | null {
  if (!zone || zone.length > MAX_ZONE_LENGTH || !IANA_NAME.test(zone) || !isValidTimezone(zone)) return null;
  const canonical = new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  return canonical && IANA_NAME.test(canonical) ? canonical : null;
}

function acceptedZone(raw: string | undefined): string | null {
  const zone = raw?.trim() ?? '';
  const hit = accepted.get(zone);
  if (hit !== undefined) return hit;
  const canonical = canonicalZone(zone);
  if (accepted.size >= MAX_CACHED) accepted.clear();
  accepted.set(zone, canonical);
  return canonical;
}

export function clientTimeZoneMiddleware(req: Request, _res: Response, next: NextFunction): void {
  const zone = acceptedZone(req.get(CLIENT_TIMEZONE_HEADER));
  if (zone) als.run({ timeZone: zone }, next);
  else next();
}

/** Пояс браузера текущего запроса; null вне запроса (MCP, фоновые задачи) или без заголовка. */
export function clientTimeZone(): string | null {
  return als.getStore()?.timeZone ?? null;
}
