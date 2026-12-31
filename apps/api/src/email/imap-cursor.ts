// Курсор приёма почты по IMAP: с какого UID забирать письма папки.
//
// Вынесено из imap-ingest.ts, когда папок с курсором стало три («Входящие»,
// спам, «Отправленные»): у каждой папки IMAP своя нумерация, и правило «где
// начать» должно быть одно на всех.

/** При первом заборе папки тянем не всю историю, а последние N писем. */
export const FIRST_SYNC_CAP = 50;

/**
 * Курсор против того, что на сервере на самом деле.
 *
 * Возвращает, с какого UID забирать, и надо ли считать это «ящик начался
 * заново». Две причины забыть курсор:
 *
 * 1. UIDVALIDITY разошлась с сохранённой — сервер так и говорит: нумерация
 *    больше не та, прежние UID ничего не значат.
 * 2. Курсор выше, чем uidNext папки. Такого не бывает у живого ящика, зато
 *    бывает у переехавшего: ящик user@example.com перенесли на другой сервер, и ERP
 *    одиннадцать дней просила «письма новее 20241» у ящика, где их 16767.
 *    Соединение проходило, ошибок не было, писем не было (21.09.2026).
 *
 * Чистая функция: её проверяют тестами, потому что ошибка здесь тихая —
 * почта просто перестаёт приходить, и никто об этом не узнаёт.
 */
export function resolveCursor(
  saved: { lastUid: number; uidValidity: number | null },
  box: { uidNext: number; uidValidity: number | null },
  opts?: { fullRestart?: boolean },
): { sinceUid: number; restarted: boolean } {
  const changedValidity = saved.uidValidity != null
    && box.uidValidity != null
    && saved.uidValidity !== box.uidValidity;
  const cursorFromFuture = saved.lastUid > 0 && box.uidNext > 0 && saved.lastUid >= box.uidNext;
  if (!changedValidity && !cursorFromFuture) return { sinceUid: saved.lastUid, restarted: false };

  // Начинаем не с нуля: тянуть всю историю переехавшего ящика незачем, нужны
  // свежие письма — та же граница, что и при первом подключении.
  // В режиме delete_on_fetch при сбросе курсора начинаем с 0 (забираем всю папку),
  // иначе старые письма останутся на сервере навсегда (#648).
  return { sinceUid: opts?.fullRestart ? 0 : firstSyncStart(box.uidNext), restarted: true };
}

/** UID, после которого начинается первый забор папки: последние FIRST_SYNC_CAP писем. */
export function firstSyncStart(uidNext: number): number {
  return Math.max(0, uidNext - 1 - FIRST_SYNC_CAP);
}

/**
 * Курсор дополнительной папки (спам, «Отправленные»): ни разу не читали —
 * последние FIRST_SYNC_CAP писем, иначе — сохранённый курсор с проверкой
 * UIDVALIDITY и «курсора из будущего».
 */
export function folderCursor(
  saved: { lastUid: number; uidValidity: number | null },
  box: { uidNext: number; uidValidity: number | null }
): number {
  if (saved.lastUid === 0) return firstSyncStart(box.uidNext);
  return resolveCursor(saved, box).sinceUid;
}
