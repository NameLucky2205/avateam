// Подключаемый провайдер внешних календарей: реализация выбирается в момент
// вызова по типу подключения и по тому, разобрались ли его креды.
//
//   • Google, Outlook, CalDAV (он же Yandex) и ICS — настоящие интеграции,
//     каждая в своём файле рядом. Есть креды — ходим в сервис.
//   • Кред нет — пустой список: календарь честно пуст, а не «сломался».
//   • CALENDAR_DEMO=1 — офлайн-мок с придуманными встречами, только для показа
//     продукта. По умолчанию выключен: на боевом эти встречи попадали в план дня
//     как настоящие.
//
// Все запросы к БД параметризованы. Окно — полузакрытый интервал [from, to).

import { pool } from '../db.js';
import { CalDavCalendarProvider, readCalDavConfig } from './caldav.js';
import { GoogleCalendarProvider, readGoogleConfig } from './google.js';
import { IcsCalendarProvider, readIcsConfig } from './ics.js';
import { OutlookCalendarProvider, readOutlookConfig } from './outlook.js';

// ─── Контракты ────────────────────────────────────────────────────────────────

/** Минимально необходимое описание подключённого календаря для провайдера. */
export interface CalendarAccountRef {
  id: number;
  provider: 'google' | 'yandex' | 'caldav' | 'ics' | 'outlook';
  color: string;
  config: Record<string, unknown>;
  /** Контекст версии подключения для фонового чтения и сохранения OAuth-токенов. */
  accountId?: number;
  userId?: number;
  syncRevision?: number;
}

/**
 * Сырое событие внешнего календаря (до маппинга в CalendarEvent). id — локальный
 * id кэш-строки calendar_events (для 'ext:N') либо детерминированный синтетический.
 */
export interface ProviderEvent {
  id: number;
  title: string;
  // У allDay это контейнеры календарных дат (полночь UTC), а не моменты:
  // модель переводит их в местную полночь пользователя перед фильтрацией окна.
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  externalId: string | null;
}

/** Контракт провайдера календаря: одна операция — получить события за окно. */
export interface CalendarProvider {
  fetchEvents(from: Date, to: Date): Promise<ProviderEvent[]>;
}

// ─── Фабрика ────────────────────────────────────────────────────────────────

/**
 * Возвращает провайдер для подключённого календаря: настоящую интеграцию, если
 * креды на месте, иначе пустой источник (или демо-мок по CALENDAR_DEMO=1).
 */
/**
 * Готово ли подключение к работе: разбирается ли config провайдером.
 *
 * Отвечает на вопрос «почему календарь пуст»: без токенов Google подключение
 * есть, а событий не будет никогда — интерфейс обязан это сказать.
 */
export function isCalendarConfigured(account: CalendarAccountRef): boolean {
  if (account.provider === 'google') return readGoogleConfig(account.config) !== null;
  if (account.provider === 'caldav' || account.provider === 'yandex') {
    return readCalDavConfig(account.config) !== null;
  }
  if (account.provider === 'ics') return readIcsConfig(account.config) !== null;
  if (account.provider === 'outlook') return readOutlookConfig(account.config) !== null;
  return false;
}

export function getCalendarProvider(account: CalendarAccountRef): CalendarProvider {
  // Реальная синхронизация при наличии кред в config; иначе — офлайн-мок
  // (демо-события / кэш) для подключений без настроенных кред.
  if (account.provider === 'google') {
    const cfg = readGoogleConfig(account.config);
    if (cfg) return new GoogleCalendarProvider(account.id, cfg,
      (_id, patch) => persistCalendarTokens(account, patch));
  }
  if (account.provider === 'caldav' || account.provider === 'yandex') {
    const cfg = readCalDavConfig(account.config);
    if (cfg) return new CalDavCalendarProvider(cfg);
  }
  if (account.provider === 'ics') {
    const cfg = readIcsConfig(account.config);
    if (cfg) return new IcsCalendarProvider(cfg);
  }
  if (account.provider === 'outlook') {
    const cfg = readOutlookConfig(account.config);
    // Обновлённые токены пишем обратно в config тем же приёмом, что и Google.
    if (cfg) {
      return new OutlookCalendarProvider(account.id, cfg,
        (_id, patch) => persistCalendarTokens(account, patch));
    }
  }
  /*
   * Кред нет — календарь пуст.
   *
   * Раньше здесь выдавались придуманные «Планёрка» и «Синхронизация команды»:
   * на боевом они выглядели как настоящие встречи, и человек планировал по
   * ним день. Хуже того, дата у них зависела от запрошенного окна, поэтому
   * «Месяц» и «Неделя» показывали одно и то же событие на разных днях.
   *
   * Демо-события остаются доступны для показа продукта — по явному
   * CALENDAR_DEMO=1, а не по умолчанию.
   */
  if (process.env.CALENDAR_DEMO === '1') return new MockCalendarProvider(account);
  return { fetchEvents: async () => [] };
}

/** Обычный refresh меняет токены, но не версию источника и не его снимки. */
async function persistCalendarTokens(account: CalendarAccountRef, patch: Record<string, unknown>): Promise<void> {
  const guarded = account.accountId !== undefined || account.userId !== undefined || account.syncRevision !== undefined;
  if (guarded) {
    if (account.accountId === undefined || account.userId === undefined || account.syncRevision === undefined) {
      throw new Error('Не задан полный контекст версии календаря');
    }
    const result = await pool.query(
      `UPDATE calendar_accounts SET config = config || $2::jsonb
        WHERE id = $1 AND account_id = $3 AND user_id = $4
          AND active = true AND sync_revision = $5`,
      [account.id, JSON.stringify(patch), account.accountId, account.userId, account.syncRevision],
    );
    if (!result.rowCount) throw Object.assign(new Error('Подключение календаря изменилось'), { code: 'CALENDAR_SOURCE_CHANGED' });
    return;
  }
  // Совместимость с прямыми вызовами провайдеров без контекста версии.
  await pool.query(`UPDATE calendar_accounts SET config = config || $2::jsonb WHERE id = $1`,
    [account.id, JSON.stringify(patch)]);
}

// ─── Мок-провайдер (офлайн, детерминированный) ───────────────────────────────

// Длительность синтетической встречи и шаблоны для детерминированной генерации.
const DEMO_EVENT_DURATION_MIN = 60;
const DEMO_EVENT_HOUR_UTC = 9; // базовый час начала (UTC) для синтетических событий
const DEMO_TITLES: readonly string[] = [
  'Синхронизация команды',
  'Встреча с клиентом',
  'Планёрка',
  'Демонстрация продукта',
  'Ревью спринта',
];
const DEMO_LOCATIONS: readonly (string | null)[] = [
  'Переговорная №1',
  'Zoom',
  'Офис',
  null,
];

/**
 * Мок-провайдер: сперва отдаёт кэш calendar_events за окно, а если кэш в окне
 * пуст — генерит детерминированные демо-события. Детерминизм по account.id +
 * дате: один и тот же запрос даёт один и тот же результат.
 */
class MockCalendarProvider implements CalendarProvider {
  constructor(private readonly account: CalendarAccountRef) {}

  async fetchEvents(from: Date, to: Date): Promise<ProviderEvent[]> {
    const cached = await this.readCache(from, to);
    if (cached.length > 0) return cached;
    return this.generate(from, to);
  }

  /** Кэш событий этого подключения за окно [from, to). */
  private async readCache(from: Date, to: Date): Promise<ProviderEvent[]> {
    const rows = (await pool.query(
      `SELECT id, title, start_at AS "startAt", end_at AS "endAt",
              all_day AS "allDay", location, external_id AS "externalId"
         FROM calendar_events
        WHERE calendar_account_id = $1
          AND start_at >= $2 AND start_at < $3
        ORDER BY start_at, id`,
      [this.account.id, from.toISOString(), to.toISOString()]
    )).rows as Array<{
      id: number;
      title: string;
      startAt: Date | string;
      endAt: Date | string | null;
      allDay: boolean;
      location: string | null;
      externalId: string | null;
    }>;
    return rows.map((r): ProviderEvent => ({
      id: r.id,
      title: r.title,
      startAt: new Date(r.startAt).toISOString(),
      endAt: r.endAt == null ? null : new Date(r.endAt).toISOString(),
      allDay: r.allDay,
      location: r.location,
      externalId: r.externalId,
    }));
  }

  /**
   * Детерминированно генерит ~2 события в неделю окна. id синтетический и
   * отрицательный (чтобы не пересекаться с реальными id кэша). Без сетевых вызовов.
   */
  private generate(from: Date, to: Date): ProviderEvent[] {
    const events: ProviderEvent[] = [];
    const dayMs = 24 * 60 * 60 * 1000;
    const seedBase = this.account.id;

    // Шаг по дням окна; событие в день, где (dayIndex + seed) кратно 3.
    let dayIndex = 0;
    for (let t = startOfUtcDay(from).getTime(); t < to.getTime(); t += dayMs, dayIndex++) {
      const slot = (dayIndex + seedBase) % 3;
      if (slot !== 0) continue;

      const start = new Date(t);
      start.setUTCHours(DEMO_EVENT_HOUR_UTC + ((dayIndex + seedBase) % 6), 0, 0, 0);
      if (start.getTime() < from.getTime() || start.getTime() >= to.getTime()) continue;

      const end = new Date(start.getTime() + DEMO_EVENT_DURATION_MIN * 60 * 1000);
      const pickIndex = (dayIndex + seedBase) % DEMO_TITLES.length;
      const locIndex = (dayIndex + seedBase) % DEMO_LOCATIONS.length;

      events.push({
        id: -(seedBase * 100000 + dayIndex), // синтетический отрицательный id
        title: DEMO_TITLES[pickIndex] ?? 'Событие',
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        allDay: false,
        location: DEMO_LOCATIONS[locIndex] ?? null,
        externalId: `mock-${seedBase}-${dayIndex}`,
      });
    }
    return events;
  }
}

/** Начало UTC-суток для переданной даты (для шага генерации по дням). */
function startOfUtcDay(d: Date): Date {
  const copy = new Date(d.getTime());
  copy.setUTCHours(0, 0, 0, 0);
  return copy;
}
