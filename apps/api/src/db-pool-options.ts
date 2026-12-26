// Пределы пулов БД приложения. Отдельным модулем — чтобы проверить разбор env
// тестом, не поднимая пулов.
//
// Без пределов любой затор становится вечным зависанием:
//   connectionTimeoutMillis — дефолт pg 0, «ждать свободное соединение
//     бесконечно». Пул исчерпан — следующий запрос висит без срока, экран
//     застывает. С пределом — честная ошибка.
//   statement_timeout — Postgres сам снимает заплутавший запрос и возвращает
//     соединение в пул, а не держит его занятым.
//
// Значения намеренно щедрые: дольше 120 с nginx (proxy_read_timeout на боевом)
// ответа всё равно не ждёт, а «Метки» на боевом отвечают до 30 с (журнал за
// октябрь 2026) — предел в 30 с, как в августовском варианте, ронял бы их.
// Разовая тяжёлая операция (импорт, сверка) поднимает предел через env;
// 0 — предел выключен.

export const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;
export const DEFAULT_STATEMENT_TIMEOUT_MS = 120_000;
const MIN_LIMIT_MS = 1_000;

export interface PoolLimits {
  connectionTimeoutMillis?: number;
  statement_timeout?: number;
}

/** Неотрицательное целое из env; 0 — «без предела», мусор — значение по умолчанию. */
function limitFromEnv(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === '') return fallback;
  const n = Math.trunc(Number(raw));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n === 0 ? 0 : Math.max(MIN_LIMIT_MS, n);
}

/** Пределы для pg.Pool. Выключенный предел в опции не попадает (дефолт pg). */
export function poolLimitsFromEnv(env: NodeJS.ProcessEnv = process.env): PoolLimits {
  const connect = limitFromEnv(env.PG_CONNECT_TIMEOUT_MS, DEFAULT_CONNECT_TIMEOUT_MS);
  const statement = limitFromEnv(env.PG_STATEMENT_TIMEOUT_MS, DEFAULT_STATEMENT_TIMEOUT_MS);
  return {
    ...(connect ? { connectionTimeoutMillis: connect } : {}),
    ...(statement ? { statement_timeout: statement } : {}),
  };
}
