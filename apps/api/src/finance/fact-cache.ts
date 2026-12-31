// Общее для отчётов, которые читают 1С снимком: долги, счета, «Хватит ли денег».
// Полный снимок живёт 5 минут; снимок со сбоем — 30 секунд и помнит, чего в нём
// нет: постоянный сбой не заставляет перечитывать всё на каждом открытии, а
// временный скоро исправится сам. «Обновить из 1С» — не чаще раза в 30 секунд.

import { t } from '@avateam/shared';
import { formatOnecConfigError, ONEC_NOT_CONFIGURED_MESSAGE, onecReaderFor } from '../integrations/onec-documents.js';
import type { OnecReader } from '../integrations/onec.js';
import type { MoneyReadOptions } from './money-fact.js';

const SNAPSHOT_TTL_MS = 5 * 60_000;
const PARTIAL_TTL_MS = 30_000;
const REFRESH_MIN_INTERVAL_MS = 30_000;

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : t('ошибка чтения 1С'));

/** Локализовать ошибку конфигурации 1С, сохраняя точную формулировку в RU. */
export function localizeOnecConfigError(error: unknown): string {
  const formatted = formatOnecConfigError(error);
  if (formatted === ONEC_NOT_CONFIGURED_MESSAGE) return t('Подключение к 1С не настроено');
  const prefix = `${ONEC_NOT_CONFIGURED_MESSAGE}: `;
  if (formatted.startsWith(prefix)) {
    return t('Подключение к 1С не настроено: {v0}', { v0: formatted.slice(prefix.length) });
  }
  return t(formatted);
}

/** Клиент 1С аккаунта или текст, почему его нет. */
export function openReader(accountId: number, opts: MoneyReadOptions): OnecReader | string {
  try { return (opts.readerFor ?? onecReaderFor)(accountId); } catch (e) { return localizeOnecConfigError(e); }
}

interface Entry<T> { at: number; value: T; problems: string[] }
interface Snapshot<T> { value: T; problems: string[]; fresh: boolean }

export class SnapshotCache<T> {
  private readonly entries = new Map<number, Entry<T>>();
  private readonly pending = new Map<number, Promise<Snapshot<T>>>();

  /**
   * Снимок из кэша или из 1С: read складывает в problems то, что прочитать не
   * удалось. fresh — снимок только что прочитан (сбои стоит записать в журнал).
   */
  async get(
    accountId: number, now: () => number, read: (problems: string[]) => Promise<T>,
  ): Promise<Snapshot<T>> {
    const hit = this.entries.get(accountId);
    if (hit && now() - hit.at < (hit.problems.length ? PARTIAL_TTL_MS : SNAPSHOT_TTL_MS)) {
      return { value: hit.value, problems: hit.problems, fresh: false };
    }
    // Два открытых отчёта не должны одновременно читать тот же снимок из 1С.
    const running = this.pending.get(accountId);
    if (running) return { ...await running, fresh: false };
    const work: Promise<Snapshot<T>> = Promise.resolve().then(async () => {
      try {
        const problems: string[] = [];
        const value = await read(problems);
        // drop/clear могли запустить новое чтение, пока старое было в сети.
        if (this.pending.get(accountId) === work) this.entries.set(accountId, { at: now(), value, problems });
        return { value, problems, fresh: true };
      } finally {
        if (this.pending.get(accountId) === work) this.pending.delete(accountId);
      }
    });
    this.pending.set(accountId, work);
    return work;
  }

  drop(accountId: number): void { this.entries.delete(accountId); this.pending.delete(accountId); }
  clear(): void { this.entries.clear(); this.pending.clear(); }
}

/** «Обновить из 1С»: можно ли сбрасывать снимки аккаунта — не чаще раза в 30 секунд. */
export class RefreshGuard {
  private readonly last = new Map<number, number>();

  allow(accountId: number, now: number): boolean {
    if (now - (this.last.get(accountId) ?? 0) < REFRESH_MIN_INTERVAL_MS) return false;
    this.last.set(accountId, now);
    return true;
  }

  clear(): void { this.last.clear(); }
}
