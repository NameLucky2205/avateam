import { createHash } from 'node:crypto';
import type { CalendarAccountRef, ProviderEvent } from './provider.js';

const TTL_MS = 30_000;
const MAX_ENTRIES = 64;
const MAX_EVENTS = 5000;
interface Entry { promise: Promise<ProviderEvent[]>; expires: number }

/** Короткий кэш внешнего чтения; локальные встречи и права в нём не хранятся. */
export class CalendarEventCache {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  get(accountId: number, userId: number, account: CalendarAccountRef,
    from: Date, to: Date, read: () => Promise<ProviderEvent[]>): Promise<ProviderEvent[]> {
    // Изменение подключения немедленно меняет ключ. Секреты не остаются в нём.
    const config = createHash('sha256').update(JSON.stringify(account.config)).digest('hex');
    const key = JSON.stringify([accountId, userId, account.id, account.provider, config, +from, +to]);
    const hit = this.entries.get(key);
    if (hit && hit.expires > this.now()) return hit.promise;
    const entry: Entry = { promise: Promise.resolve([]), expires: Infinity };
    entry.promise = Promise.resolve().then(read).then(events => {
      entry.expires = this.now() + TTL_MS;
      if (events.length > MAX_EVENTS && this.entries.get(key) === entry) this.entries.delete(key);
      return events;
    }, error => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
      throw error;
    });
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    return entry.promise;
  }
}
