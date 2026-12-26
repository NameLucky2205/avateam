-- Таблица журнала приложения в базе avateam_logs (задача #60722).
--
-- было:  базы логов нет (01-create-database.sql её создаёт);
-- стало: одна таблица app_logs; приложение пишет в неё пачками
--        (apps/api/src/app-logs), экран «Настройки → Журнал приложения» читает;
-- почему без секционирования по дням: на 16.10.2026 боевой пишет ~5–6 тыс.
--        записей в сутки, за 30 дней это ~170 тыс. строк. Удаление старого
--        порциями по индексу времени (раз в сутки, воркер) на таком объёме —
--        доли секунды, а секции добавили бы ежедневное создание таблиц и
--        отдельную точку отказа. Вырастет на порядки — секционировать.
--
-- Запуск — под суперпользователем, к базе avateam_logs:
--   docker exec -i avateam-pg psql -U avateam -d avateam_logs -v ON_ERROR_STOP=1 \
--     < packages/db/logs/02-schema.sql
-- Идемпотентен: повторный запуск ничего не ломает.

-- Поиск подстроки по тексту (ILIKE '%…%') — по триграммному индексу.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS app_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts          timestamptz NOT NULL,             -- время записи в процессе (pino time)
  level       smallint    NOT NULL,             -- 10 trace … 30 info, 40 warn, 50 error, 60 fatal
  module      text,                             -- log('worker') → 'worker'
  msg         text        NOT NULL DEFAULT '',
  req_id      text,                             -- номер HTTP-запроса (UUID)
  user_id     bigint,                           -- кто сделал запрос
  account_id  bigint,                           -- аккаунт запроса; NULL — фоновые задачи
  err_type    text,
  err_message text,
  err_stack   text,
  extra       jsonb       NOT NULL DEFAULT '{}'::jsonb, -- остальные поля записи
  inserted_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE app_logs IS 'Журнал приложения AVATEAM (копия stdout от уровня LOG_DB_LEVEL). Хранится LOG_DB_RETENTION_DAYS дней.';

-- Лента «новые сверху» и курсор (ts, id); по нему же уборка старого.
CREATE INDEX IF NOT EXISTS app_logs_ts_id_idx ON app_logs (ts DESC, id DESC);
-- Фильтр «предупреждения и ошибки»: их мало, частичный индекс крошечный.
CREATE INDEX IF NOT EXISTS app_logs_problems_idx ON app_logs (ts DESC, id DESC) WHERE level >= 40;
CREATE INDEX IF NOT EXISTS app_logs_module_ts_idx ON app_logs (module, ts DESC);
CREATE INDEX IF NOT EXISTS app_logs_req_id_idx ON app_logs (req_id) WHERE req_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS app_logs_account_ts_idx ON app_logs (account_id, ts DESC) WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS app_logs_msg_trgm_idx ON app_logs USING gin (msg gin_trgm_ops);
CREATE INDEX IF NOT EXISTS app_logs_err_message_trgm_idx ON app_logs USING gin (err_message gin_trgm_ops)
  WHERE err_message IS NOT NULL;

-- Права роли журнала: писать, читать, удалять старое. Ни DDL, ни UPDATE —
-- запись журнала задним числом не правится.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO avateam_logs;
REVOKE ALL ON app_logs FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON app_logs TO avateam_logs;
DO $$
BEGIN
  EXECUTE format('GRANT USAGE ON SEQUENCE %s TO avateam_logs', pg_get_serial_sequence('app_logs', 'id'));
END
$$;
