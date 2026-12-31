import { describe, expect, it } from 'vitest';
import { resolveCursor } from '../email/imap-ingest.js';

/**
 * Курсор приёма почты.
 *
 * Ошибка здесь тихая и дорогая: письма просто перестают приходить, сервер
 * отвечает «новых нет», в журнале чисто. Так ящик a@example.com молчал
 * одиннадцать дней — он переехал с Яндекса на Beget, нумерация писем началась
 * заново, а ERP продолжала просить «письма новее 20241» у ящика, где их 16767
 * (21.09.2026).
 */
describe('курсор приёма писем', () => {
  it('обычный ящик: курсор остаётся там, где остановились', () => {
    const r = resolveCursor({ lastUid: 100, uidValidity: 7 }, { uidNext: 140, uidValidity: 7 });

    expect(r).toEqual({ sinceUid: 100, restarted: false });
  });

  it('сменилась UIDVALIDITY — прежние номера ничего не значат, начинаем заново', () => {
    const r = resolveCursor({ lastUid: 100, uidValidity: 7 }, { uidNext: 40, uidValidity: 99 });

    expect(r.restarted).toBe(true);
    // Не с нуля: всю историю переехавшего ящика тянуть незачем.
    expect(r.sinceUid).toBeLessThan(40);
  });

  it('курсор выше, чем есть писем: ровно случай a@example.com', () => {
    const r = resolveCursor({ lastUid: 20241, uidValidity: null }, { uidNext: 16768, uidValidity: null });

    expect(r.restarted).toBe(true);
    expect(r.sinceUid).toBe(16768 - 1 - 50);
  });

  it('курсор равен uidNext — тоже из будущего: следующего письма с таким UID не будет', () => {
    expect(resolveCursor({ lastUid: 50, uidValidity: null }, { uidNext: 50, uidValidity: null }).restarted)
      .toBe(true);
  });

  it('маленький ящик после сброса начинается с нуля, а не с отрицательного', () => {
    const r = resolveCursor({ lastUid: 900, uidValidity: 1 }, { uidNext: 3, uidValidity: 2 });

    expect(r.sinceUid).toBe(0);
  });

  it('сервер не сказал UIDVALIDITY — на одном молчании курсор не сбрасываем', () => {
    const r = resolveCursor({ lastUid: 100, uidValidity: 7 }, { uidNext: 140, uidValidity: null });

    expect(r).toEqual({ sinceUid: 100, restarted: false });
  });

  it('первый забор (курсор 0) решается не здесь и трогать его не надо', () => {
    const r = resolveCursor({ lastUid: 0, uidValidity: null }, { uidNext: 900, uidValidity: 3 });

    expect(r).toEqual({ sinceUid: 0, restarted: false });
  });

  it('в режиме delete_on_fetch (fullRestart) сброс по UIDVALIDITY начинает с 0 (#648)', () => {
    const r = resolveCursor(
      { lastUid: 100, uidValidity: 7 },
      { uidNext: 200, uidValidity: 8 },
      { fullRestart: true },
    );

    expect(r).toEqual({ sinceUid: 0, restarted: true });
  });

  it('в режиме delete_on_fetch (fullRestart) без смены UIDVALIDITY и при lastUid < uidNext курсор сохраняется (#648)', () => {
    const r = resolveCursor(
      { lastUid: 100, uidValidity: 7 },
      { uidNext: 101, uidValidity: 7 },
      { fullRestart: true },
    );

    expect(r).toEqual({ sinceUid: 100, restarted: false });
  });
});
