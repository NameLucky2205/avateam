import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from './logger.js';
import { poolLimitsFromEnv } from './db-pool-options.js';
import { closePools } from './runtime/pools.js';
import { t } from '@avateam/shared';

const lg = log('db');

// BIGINT (oid 20) -> JS number (наши id влезают в Number.MAX_SAFE_INTEGER).
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

// ─── Пулы ────────────────────────────────────────────────────────────────────
// Рантайм приложения подключается ролью avateam_app (NOSUPERUSER/NOBYPASSRLS) — RLS
// из 0036 реально применяется. Контекст аккаунта (app.current_account) ставится ПЕР-ЗАПРОС
// из ALS (multi-tenant): обёртка ниже на каждый query берёт соединение, делает SET и
// освобождает. Без ALS-контекста устанавливаем недействительный аккаунт 0.
// В проде дефолтные креды (логин=пароль) недопустимы — падаем на старте, если env
// не задан. В dev/test разрешён локальный фолбэк для docker-compose Postgres.
const IS_PROD = process.env.NODE_ENV === 'production';
function requireDbUrl(envName: 'APP_DATABASE_URL' | 'DATABASE_URL', devFallback: string): string {
  const value = process.env[envName];
  if (value && value.length > 0) return value;
  if (IS_PROD) {
    throw new Error(t('{v0} не задан. В production обязателен явный DSN (дефолтные креды avateam/avateam запрещены).', { v0: envName }));
  }
  return devFallback;
}
const APP_DATABASE_URL = requireDbUrl('APP_DATABASE_URL', 'postgres://avateam_app:avateam_app@localhost:5544/avateam');
// bypass-пул (avateam, СУПЕРПОЛЬЗОВАТЕЛЬ → обходит RLS): только для ДО-авторизационных
// операций (логин ищет пользователя по login через ВСЕ аккаунты — контекста ещё нет).
const BYPASS_DATABASE_URL = requireDbUrl('DATABASE_URL', 'postgres://avateam:avateam@localhost:5544/avateam');

// max: дефолт pg = 10 (мало под конкурентных пользователей); keepAlive — против
// тихого обрыва простаивающих соединений прокси/файрволом.
const POOL_MAX = Math.max(4, Math.trunc(Number(process.env.PG_POOL_MAX) || 20));
// Пределы ожидания соединения и запроса — см. db-pool-options.ts.
// Короткие интерактивные запросы с рекурсивной видимостью не должны тратить
// сотни миллисекунд на JIT. Настройка только наших сессий, без ALTER SYSTEM.
const poolOptions = { max: POOL_MAX, keepAlive: true, options: '-c jit=off', ...poolLimitsFromEnv() };
const realPool = new pg.Pool({ connectionString: APP_DATABASE_URL, ...poolOptions });
const bypassPool = new pg.Pool({ connectionString: BYPASS_DATABASE_URL, ...poolOptions });
let closingPools: Promise<void> | undefined;

/** Runtime shutdown only: both application and cross-account pools, once. */
export function closeDatabasePools(): Promise<void> {
  return closingPools ??= closePools([realPool, bypassPool]);
}
// Обрыв ПРОСТАИВАЮЩЕГО соединения (перезапуск Postgres, сеть) пул сообщает
// событием 'error'. Без слушателя это необработанное исключение — и падение
// всего API. Соединение пул уже выбросил сам; здесь только видимость в журнале.
for (const [name, p] of [['app', realPool], ['bypass', bypassPool]] as const) {
  p.on('error', (err) => lg.error({ err, pool: name }, 'ошибка простаивающего соединения с базой'));
}

// ─── ALS-контекст аккаунта ───────────────────────────────────────────────────
interface ReqCtx { accountId: number; }
const als = new AsyncLocalStorage<ReqCtx>();

/** Выполнить fn в контексте аккаунта (HTTP-middleware и фоновые задачи). */
export function runWithAccount<T>(accountId: number, fn: () => T): T {
  return als.run({ accountId }, fn);
}
/** Текущий аккаунт из ALS-контекста, либо null (вне запроса). */
export function currentAccountId(): number | null {
  return als.getStore()?.accountId ?? null;
}

/** Установить оба RLS-контекста одним запросом при каждом checkout. */
async function setCtx(client: pg.PoolClient, acc: number): Promise<void> {
  // Не кэшируем настройки соединения: оно может перейти другому tenant.
  // Объединяем только две установки — экономим круг до PostgreSQL.
  const multiTenantOwners = (process.env.FINANCE_ACCESS_MODE ?? '').trim().toLowerCase() === 'owners';
  const configuredOwner = Number(process.env.FINANCE_OWNER_ACCOUNT_ID);
  const financeAccount = multiTenantOwners
    ? (Number.isSafeInteger(acc) && acc > 0 ? String(Math.trunc(acc)) : '0')
    : (Number.isSafeInteger(configuredOwner) && configuredOwner > 0 ? String(configuredOwner) : '0');
  await client.query(
    "SELECT set_config('app.current_account', $1, false), set_config('app.finance_owner_account', $2, false)",
    [String(Math.trunc(acc)), financeAccount],
  );
}

function accountForCheckout(acc: number | undefined): number {
  if (acc != null) return acc;
  // Прямые вызовы моделей в Vitest обходят HTTP/ALS и исторически используют
  // seed-аккаунт 1. В production отсутствие контекста остаётся fail-closed.
  return process.env.NODE_ENV === 'test' ? 1 : 0;
}

// ─── Обёртка пула приложения ─────────────────────────────────────────────────
// Минимальный интерфейс query — его реализуют и AppPool, и pg.PoolClient, поэтому
// `const db: Db = client ?? pool` остаётся вызываемым (без union перегрузок pg).
export interface Db {
  query<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}
export interface AppPool extends Db {
  connect(): Promise<pg.PoolClient>;
  end(): Promise<void>;
}

/*
 * Запрос без контекста аккаунта — это не «запрос по умолчанию».
 *
 * Политика RLS написана через current_setting('app.current_account', true):
 * контекста нет → NULL → условие account_id = NULL ложно для каждой строки, и
 * запрос возвращает ПУСТО без единой ошибки. Отсюда берутся «однократные»
 * пустые списки и отчёты, которые через минуту показывают сто девятнадцать
 * записей: SET живёт на соединении, и повезло или не повезло — зависит от
 * того, какое соединение досталось из пула.
 *
 * Без контекста принудительно ставим аккаунт 0 при каждом checkout: соединение
 * могло остаться с SET от другого запроса, а RLS не умеет это отличить.
 */
const noCtxSeen = new Set<string>();

function warnNoAccountContext(text: string): void {
  // В тестах контекста нет почти нигде: они зовут функции напрямую, минуя
  // HTTP-слой, который его и ставит. Там это не находка, а фон.
  if (process.env.NODE_ENV === 'test') return;
  // Об одном и том же месте говорим один раз за жизнь процесса. Иначе это не
  // диагностика, а поток: такие вызовы идут пачками (тесты дёргают функции
  // напрямую), и журнал превращается в шум, в котором ничего не найти.
  const stack = new Error('запрос без контекста аккаунта').stack ?? '';
  const site = stack.split('\n').slice(2, 5).join(' | ');
  if (noCtxSeen.has(site)) return;
  noCtxSeen.add(site);

  const sql = text.replace(/\s+/g, ' ').trim().slice(0, 100);
  lg.warn({ sql, stack }, 'запрос к БД без контекста аккаунта: RLS отдаст пусто');
}

export const pool: AppPool = {
  async query(text, params) {
    const acc = als.getStore()?.accountId;
    if (acc == null) {
      warnNoAccountContext(text);
    }
    // Контекст устанавливается при КАЖДОМ checkout, включая вызовы без ALS.
    const client = await realPool.connect();
    try {
      await setCtx(client, accountForCheckout(acc));
      return await client.query(text, params as unknown[]);
    } finally {
      client.release();
    }
  },
  async connect() {
    const client = await realPool.connect();
    const acc = als.getStore()?.accountId;
    if (acc == null) warnNoAccountContext('connect() без контекста');
    try {
      await setCtx(client, accountForCheckout(acc));
    } catch (err) {
      client.release();
      throw err;
    }
    return client;
  },
  end: () => realPool.end(),
};

/** Прямой query в обход RLS (avateam-суперпользователь). ТОЛЬКО для до-авторизационных
 *  операций (логин) и фоновых КРОСС-аккаунтных опросов воркера. НЕ использовать в
 *  обычных роутах — там RLS обязателен. */
export function bypassQuery<R extends pg.QueryResultRow = any>(
  text: string, params?: unknown[]
): Promise<pg.QueryResult<R>> {
  return bypassPool.query<R>(text, params as unknown[]);
}

/** Соединение в обход RLS (для транзакций воркера, опрашивающих ВСЕ аккаунты). */
export function bypassConnect(): Promise<pg.PoolClient> {
  return bypassPool.connect();
}

/** Выполнить функцию в транзакции (контекст аккаунта ставится connect()'ом из ALS). */
export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
