-- База и роль журнала приложения (задача #60722).
--
-- было:  логи — только stdout контейнера; выкладка пересоздаёт контейнер, и
--        `docker logs` пропадают вместе с ним;
-- стало: копия журнала от уровня info — в отдельной базе avateam_logs на том же
--        сервере Postgres (контейнер avateam-pg);
-- почему отдельная база, а не таблица в avateam: журнал растёт и чистится по
--        своему ритму, не раздувает бэкапы и VACUUM основной базы, а роль
--        журнала не видит ни одной таблицы с данными клиентов.
--
-- Запуск — под суперпользователем, к служебной базе postgres (CREATE DATABASE
-- не работает внутри транзакции, поэтому не через migrate.mjs):
--   docker exec -i avateam-pg psql -U avateam -d postgres -v ON_ERROR_STOP=1 \
--     < packages/db/logs/01-create-database.sql
-- Скрипт идемпотентен. Пароль роли здесь НЕ задаётся — отдельной командой из
-- SELF_HOSTING.md («Журнал приложения»), чтобы он не лёг в репозиторий и историю оболочки.

-- Роль: только вход и только в свою базу. Без SUPERUSER/CREATEDB/CREATEROLE,
-- без обхода RLS; не больше 10 соединений (приложению хватает 3).
SELECT 'CREATE ROLE avateam_logs LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 10'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'avateam_logs')
\gexec

-- Владелец базы — суперпользователь avateam: схему меняет он, а не приложение.
SELECT 'CREATE DATABASE avateam_logs OWNER avateam ENCODING ''UTF8'' TEMPLATE template0'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'avateam_logs')
\gexec

-- По умолчанию CONNECT к новой базе есть у PUBLIC, то есть у avateam_app тоже.
-- Закрываем: в базу логов ходят только её роль и суперпользователь.
REVOKE ALL ON DATABASE avateam_logs FROM PUBLIC;
GRANT CONNECT ON DATABASE avateam_logs TO avateam_logs;
