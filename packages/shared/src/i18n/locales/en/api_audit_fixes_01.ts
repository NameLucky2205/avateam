// English translation shard for API i18n audit fixes (data quality, channels,
// email, finance, CRM overview/summary, docs reminder, KB freshness, MCP Code Mode & AI).

export const EN_API_AUDIT_FIXES_01: Record<string, string> = {
  // AI run_analysis tool (apps/api/src/ai/chat-code-tool.ts)
  'В аналитическом коде доступны только инструменты чтения':
    'Only read-only tools are allowed in analytical code',
  'Выполнить read-only аналитический JavaScript-код в изолированной песочнице для многошаговой аналитики, агрегаций, подсчётов, фильтрации и объединения данных по записям, доскам, базе знаний и пользователям. Внутри `code` (тело async-функции с `return`) вызывай `await erp.call(toolName, args)` ТОЛЬКО с инструментами чтения: {v0} (список доступен в `erp.tools`). Пишущие действия здесь строго запрещены — любые изменения данных предлагай обычными пишущими инструментами, чтобы человек подтвердил их.':
    'Execute read-only analytical JavaScript code in an isolated sandbox for multi-step analytics, aggregations, counts, filtering, and joining data across records, boards, knowledge base, and users. Inside `code` (an async function body with `return`), call `await erp.call(toolName, args)` ONLY with read-only tools: {v0} (available in `erp.tools`). Write actions are strictly forbidden here — propose any data changes via regular write tools so the user can confirm them.',
  'Тело async-функции на JavaScript (можно использовать await, Promise.all, console.log и return). Для чтения данных используй await erp.call(toolName, args) только с read-only инструментами.':
    'Async JavaScript function body (supports await, Promise.all, console.log, and return). To read data, call await erp.call(toolName, args) with read-only tools only.',
  'Краткое пояснение цели расчёта или выборки (опционально).':
    'Brief explanation of the calculation or query purpose (optional).',
  'Передайте непустой JavaScript-код в параметре code':
    'Provide non-empty JavaScript code in the code parameter',
  'Неизвестный инструмент чтения: {v0}':
    'Unknown read-only tool: {v0}',

  // Channels status (apps/api/src/channels/status.ts)
  'Для подключения ящиков нужен MS_MAIL_CLIENT_ID (приложение Azure AD).':
    'MS_MAIL_CLIENT_ID (Azure AD application) is required to connect mailboxes.',
  'Добавьте и подключите бота в «Настройки → Каналы».':
    'Add and connect a bot in "Settings → Channels".',
  'Подключите интеграцию Wazzup в «Настройки → Каналы».':
    'Connect the Wazzup integration in "Settings → Channels".',
  'Для приёма звонков подключите «Интеграционный API» Ростелекома и задайте идентификатор, ключ подписи и домен АТС на сервере.':
    'To receive calls, enable Rostelecom Integration API and configure the client ID, signing key, and PBX domain on the server.',

  // CRM client summary & company overview (apps/api/src/crm/*)
  'Счёт {v0}': 'Invoice {v0}',
  'не оплачен: {v0}, срок {v1}': 'unpaid: {v0}, due {v1}',
  'не оплачен: {v0}': 'unpaid: {v0}',
  'Сводка по клиенту доступна только сотрудникам':
    'Client summary is available to staff members only',
  'По этому клиенту ещё нет общения, обращений и счетов — сводить нечего.':
    'There are no communications, tickets, or invoices for this client yet — nothing to summarize.',
  '{v0} Ниже — последние события по клиенту без выводов.':
    '{v0} Below are the latest client events without AI takeaways.',
  'ИИ не дал сводку со ссылками на источники. Ниже — последние события по клиенту без выводов.':
    'AI did not return a summary with source references. Below are the latest client events without takeaways.',
  'Показаны доступные вам записи и счета по вашим сделкам.':
    'Showing records available to you and invoices for your deals.',
  'Показаны доступные записи компании; счета и оплаты — по данным 1С.':
    'Showing available company records; invoices and payments are based on 1C data.',

  // Data quality (apps/api/src/data-quality.ts)
  'Задачи без исполнителя': 'Tasks without assignee',
  'Задачи без срока': 'Tasks without due date',
  'Сделки и договоры без контрагента': 'Deals and contracts without company',
  'Связь с контрагентом в корзине': 'Link to trashed company',
  'Записи без названия': 'Records without title',
  'Для этой проверки исправление выполняется в карточке записи':
    'For this check, fixes must be made directly on the record card',
  'Исполнитель должен быть активным сотрудником этой организации':
    'Assignee must be an active staff member of this organization',
  'Часть записей уже изменилась или недоступна. Обновите проверку.':
    'Some records have changed or are no longer accessible. Refresh the check.',
  'Нет права изменять запись #{v0}': 'No permission to edit record #{v0}',
  'Записи изменились после предпросмотра. Проверьте изменения ещё раз.':
    'Records changed after preview. Review the changes again.',
  'Исправлено в центре качества данных: {v0}':
    'Fixed in Data Quality Center: {v0}',

  // Docs reminder (apps/api/src/dev/docs-reminder.ts)
  'Скрытая страница вики': 'Hidden wiki page',
  'Не забудьте обновить документацию: {v0} и ещё {v1}.':
    'Remember to update documentation: {v0} and {v1} more.',
  'Не забудьте обновить документацию: {v0}.':
    'Remember to update documentation: {v0}.',
  'Не забудьте обновить отмеченную документацию ({v0}).':
    'Remember to update the marked documentation ({v0}).',

  // Email folders & cancel-send refusals (apps/api/src/email/model.ts)
  'Помеченные': 'Starred',
  'Письмо уже отправляется — остановить нельзя':
    'Message is already being sent and cannot be stopped',
  'Остановить уже нельзя. Подтверждения отправки пока нет. Если статус не меняется, проверьте доставку у провайдера.':
    'Cannot stop anymore. Delivery is not confirmed yet. If the status does not change, check delivery with your mail provider.',
  'Письмо уже отправлено — остановить нельзя':
    'Message has already been sent and cannot be stopped',
  'Письма уже нет в «Исходящих»':
    'Message is no longer in Outbox',

  // Finance API (apps/api/src/finance/*)
  'ошибка чтения 1С': '1C read error',
  'в плане счетов 1С нет счетов выручки 90.01, 91.01':
    '1C chart of accounts does not include revenue accounts 90.01, 91.01',
  'план счетов 1С не получен': '1C chart of accounts was not retrieved',
  '1С не вернула ни одной проводки за месяц':
    '1C returned no accounting entries for the month',
  'Не получены месяцы из 1С — {v0}': 'Failed to fetch months from 1C — {v0}',
  'Затраты на счетах 20, 25, 26 до закрытия месяца не учтены — проводки 1С не прочитаны: {v0}':
    'Costs on accounts 20, 25, 26 before month-end close are excluded — 1C entries not read: {v0}',
  'Проводки 1С со сценарием исключены из факта — нет справочника сценариев или в нём нет «Фактического»: {v0}':
    '1C entries with a scenario were excluded from actuals — scenarios catalog missing or has no "Actual" scenario: {v0}',
  'Статьи плана счетов из 1С не получены: {v0}':
    'Failed to fetch chart of accounts items from 1C: {v0}',
  'Прочее': 'Other',
  'Без статьи': 'No item',
  'Без названия в 1С': 'Unnamed in 1C',
  'Подключение к 1С не настроено: {v0}': '1C connection not configured: {v0}',
  'Расчёты с персоналом': 'Payroll settlements',
  'Расчёты по налогам': 'Tax settlements',
  'Подотчётные суммы': 'Employee advances',
  'Запасы': 'Inventory',
  'Кредиты и займы': 'Loans and borrowings',
  'Движение денег для дивидендов': 'Cash flows for dividends',
  '{v0} из 1С не получены: {v1}': '{v0} could not be fetched from 1C: {v1}',
  'План счетов из 1С не получен: {v0}':
    'Failed to fetch chart of accounts from 1C: {v0}',
  'Статья не найдена в 1С': 'Item not found in 1C',
  'Статьи ДДС и сценарии из 1С не получены: {v0}':
    'Failed to fetch cash flow items and scenarios from 1C: {v0}',
  'Названия счетов и касс из 1С не получены: {v0}':
    'Failed to fetch bank account and cash desk names from 1C: {v0}',
  'Названия контрагентов из 1С не получены: {v0}':
    'Failed to fetch counterparty names from 1C: {v0}',
  'Остатки денег из 1С не получены: {v0}':
    'Failed to fetch cash balances from 1C: {v0}',
  'Налог': 'Tax',
  'Свой счёт': 'Own account',
  'Счёт учёта': 'Ledger account',
  'Касса без названия': 'Unnamed cash desk',
  'Счёт без названия': 'Unnamed account',
  'Без счёта': 'No account',
  'Без контрагента': 'No company',
  '{v0} без названия': 'Unnamed {v0}',
  'Не из справочника контрагентов': 'Not in counterparties directory',
  'Сценарий не найден в 1С': 'Scenario not found in 1C',
  'Переводы между своими счетами требуют сверки. Разница по месяцам (₽) — {v0}':
    'Transfers between own accounts require reconciliation. Monthly difference (RUB) — {v0}',
  'В 1С не найдена часть статей ДДС за {v0}. Внутренние переводы неотличимы от других платежей. Поступления и выплаты за эти месяцы и итоги периода неполные':
    'Some cash flow items in 1C were not found for {v0}. Internal transfers cannot be separated from other payments. Inflows, outflows for these months, and period totals are incomplete',
  'Чистый поток за {v0} и итог за период скрыты до сверки переводов':
    'Net cash flow for {v0} and the period total are hidden until transfers are reconciled',
  'Движения 1С со сценарием исключены из факта — нет справочника сценариев или в нём нет «Фактического»':
    '1C transactions with a scenario were excluded from actuals — scenarios catalog missing or has no "Actual" scenario',
  'Нет оборотов за месяцы {v0}. Итоги за период неполные.':
    'No turnovers for months {v0}. Period totals are incomplete.',
  'БДР: {v0}': 'P&L: {v0}',
  'Прибыль из БДР не посчитана: {v0}': 'P&L profit could not be calculated: {v0}',
  'Подключение к 1С:Бухгалтерии не настроено. Обратитесь к администратору.':
    '1C:Accounting connection is not configured. Contact your administrator.',
  'Расчёты с покупателями': 'Customer settlements',
  'Расчёты с поставщиками': 'Supplier settlements',
  'Расчёты с прочими контрагентами': 'Other counterparty settlements',
  'Счета покупателям': 'Customer invoices',
  'Счета поставщиков': 'Supplier invoices',
  'Оплата счетов из 1С не получена: {v0}':
    'Failed to fetch invoice payments from 1C: {v0}',
  '{v0} из 1С расходятся с регистром оплаты. Обновите календарь.':
    '{v0} from 1C do not match the payment register. Refresh the calendar.',
  'План денег не прочитан: {v0}': 'Failed to read cash plan: {v0}',
  'В 1С не найдена часть статей ДДС. Из сверки плана и оценки оборотов исключены месяцы {v0}.':
    'Some cash flow items were not found in 1C. Months {v0} were excluded from plan reconciliation and turnover estimates.',
  'Сценарии 1С не определены. Оценка по прошлым месяцам отключена.':
    '1C scenarios are not defined. Estimates based on previous months are disabled.',
  'Факт текущего месяца недоступен. Остаток месячного плана в прогноз не включён.':
    'Current month actuals are unavailable. Remaining monthly plan is excluded from the forecast.',

  // Knowledge base freshness (apps/api/src/knowledge/freshness.ts)
  'Статья базы знаний «{v0}» устарела — проверьте актуальность':
    'Knowledge base article "{v0}" is stale — please verify its accuracy',
  'Пора проверить актуальность статьи базы знаний «{v0}»':
    'Time to review knowledge base article "{v0}" for accuracy',

  // MCP Code Mode (apps/api/src/mcp/code-mode.ts)
  'Максимум результатов (по умолчанию {v0}, до {v1})':
    'Maximum results (default {v0}, up to {v1})',
  'Таймаут в мс (по умолчанию {v0}, до {v1})':
    'Timeout in ms (default {v0}, up to {v1})',
  'Таймаут в мс (по умолчанию 10000, до 30000)':
    'Timeout in ms (default 10000, up to 30000)',
  '## Режим MCP Code Mode': '## MCP Code Mode',
  'Вы подключены к AVATEAM MCP в режиме Code Mode (всего 2 инструмента: `search_tools` и `execute`).':
    'You are connected to AVATEAM MCP in Code Mode (only 2 tools: `search_tools` and `execute`).',
  '1. Для поиска инструментов и их точных схем вызывайте `search_tools` (пустой вызов покажет доступные группы; `query`/`group` вернут нужные `inputSchema`).':
    '1. To discover tools and their exact schemas, call `search_tools` (an empty call lists available groups; `query`/`group` return matching `inputSchema` definitions).',
  '2. Для выполнения цепочек запросов вызывайте `execute` и передавайте тело async JS-функции: используйте `await erp.call(toolName, args)` и `Promise.all(...)`, фильтруйте и агрегируйте массивы прямо в JS до `return` (лимиты: до 25 вызовов, 10 с по умолчанию / 30 с макс., ответ до 32 КБ).':
    '2. To run chained queries, call `execute` with an async JS function body: use `await erp.call(toolName, args)` and `Promise.all(...)`, filter and aggregate arrays directly in JS before `return` (limits: up to 25 calls, 10s default / 30s max, response up to 32 KB).',
  '3. Для проверки сценария с изменениями передавайте `dryRun: true`: чтение выполнится, write-инструменты с поддержкой `dry_run` принудительно получат `dry_run: true`, остальные write-вызовы будут отклонены (403).':
    '3. To preview a mutating workflow, pass `dryRun: true`: read calls execute normally, write tools supporting `dry_run` receive `dry_run: true` automatically, and other write calls are rejected (403).',
  '4. Если в аккаунте подключены навыки, внутри `execute` доступны `await erp.listSkills()` и `await erp.runSkill(slug, input)`.':
    '4. If skills are enabled for the account, `await erp.listSkills()` and `await erp.runSkill(slug, input)` are available inside `execute`.',
  '5. Каждый вызов `erp.call(...)` проходит те же проверки редакции, политики ключа, RBAC, RLS, `idempotencyKey` и аудит в журнале действий, что и прямой MCP-вызов.':
    '5. Every `erp.call(...)` goes through the same edition, API key policy, RBAC, RLS, `idempotencyKey`, and action log audit checks as a direct MCP call.',
  'Инструмент "{v0}" не поддерживает dryRun=true — отмените dryRun после проверки':
    'Tool "{v0}" does not support dryRun=true — disable dryRun after verification',
  'Инструмент "{v0}" изменяет данные без режима dry_run. Проверьте план действий и повторите execute с dryRun: false.':
    'Tool "{v0}" mutates data without dry_run support. Review the plan and rerun execute with dryRun: false.',
  'В режиме MCP Code Mode доступны только инструменты "search_tools" и "execute" (получено: "{v0}"). Найдите инструмент через search_tools и вызовите его внутри execute через await erp.call("{v0}", args).':
    'In MCP Code Mode only "search_tools" and "execute" tools are available (received: "{v0}"). Find the tool via search_tools and invoke it inside execute using await erp.call("{v0}", args).',
  'Используйте search_tools для поиска схем инструментов и execute для запуска JS-скрипта с await erp.call(name, args).':
    'Use search_tools to find tool schemas and execute to run a JS script with await erp.call(name, args).',

  // MCP Code Sandbox (apps/api/src/mcp/code-sandbox.ts)
  'Код скрипта не может быть пустым': 'Script code cannot be empty',
  'Размер кода превышает предел {v0} байт': 'Code size exceeds the {v0}-byte limit',
  'Передайте непустой JavaScript-код для выполнения':
    'Provide non-empty JavaScript code to execute',
  'Размер кода ({v0} байт) превышает предел {v1} байт':
    'Code size ({v0} bytes) exceeds the {v1}-byte limit',
  'Ошибка выполнения скрипта': 'Script execution error',
  'Укажите имя инструмента в erp.call(name, args)':
    'Specify the tool name in erp.call(name, args)',
  'Превышен лимит вызовов инструментов за один запуск ({v0})':
    'Tool call limit exceeded for a single run ({v0})',
  'Аргументы erp.call должны быть сериализуемым JSON-объектом':
    'erp.call arguments must be a serializable JSON object',
  'Аргументы erp.call должны быть объектом':
    'erp.call arguments must be an object',
  'Параметры навыка input должны быть объектом':
    'Skill input parameters must be an object',
  'Превышен лимит вызовов за один запуск ({v0})':
    'Call limit exceeded for a single run ({v0})',
  'Аргумент erp.saveSkill должен быть объектом':
    'erp.saveSkill argument must be an object',
  'Ошибка инициализации песочницы: {v0}':
    'Sandbox initialization error: {v0}',
  'Превышено время выполнения скрипта ({v0} мс)':
    'Script execution timed out ({v0} ms)',
  'Ошибка синтаксиса/запуска: {v0}': 'Syntax/startup error: {v0}',
  'Выполнение скрипта прервано лимитом ресурсов (память или время)':
    'Script execution aborted due to resource limits (memory or time)',
  'Превышен лимит памяти/стека песочницы: {v0}':
    'Sandbox memory/stack limit exceeded: {v0}',
  'Размер результата ({v0} байт) превышает лимит {v1} байт. Отфильтруйте или агрегируйте данные внутри скрипта перед return.':
    'Result size ({v0} bytes) exceeds the {v1}-byte limit. Filter or aggregate data inside the script before returning.',
  'Превышен лимит ресурсов песочницы: {v0}':
    'Sandbox resource limit exceeded: {v0}',
  'Слишком много одновременных запусков песочницы (лимит {v0}). Попробуйте позже.':
    'Too many concurrent sandbox executions (limit {v0}). Please try again later.',

  // MCP Code Skills (apps/api/src/mcp/code-skills.ts)
  'Описание не должно превышать {v0} символов':
    'Description must not exceed {v0} characters',
  'Схема входных параметров превышает {v0} байт':
    'Input schema exceeds {v0} bytes',
  'Неизвестный инструмент в requiredTools: "{v0}"':
    'Unknown tool in requiredTools: "{v0}"',
  'Навык в режиме «Только чтение» не может требовать инструмент записи "{v0}"':
    'A read-only skill cannot require write tool "{v0}"',
  'Синтаксическая ошибка в коде навыка: {v0}':
    'Syntax error in skill code: {v0}',
  'Навык со slug "{v0}" уже существует':
    'A skill with slug "{v0}" already exists',
  'Превышена максимальная глубина вложенного вызова навыков ({v0})':
    'Maximum nested skill call depth exceeded ({v0})',
  'Инструмент "{v0}", требуемый навыком "{v1}", недоступен в текущей редакции':
    'Tool "{v0}" required by skill "{v1}" is not available in the current edition',
  'Недостаточно прав для запуска навыка "{v0}": отсутствует доступ к инструменту "{v1}"':
    'Insufficient permissions to run skill "{v0}": missing access to tool "{v1}"',
  'Навык в режиме «Только чтение» не может вызывать инструмент записи "{v0}"':
    'A read-only skill cannot call write tool "{v0}"',
  'Инструмент не найден: {v0}': 'Tool not found: {v0}',
  'Инструмент "{v0}" недоступен в текущей редакции':
    'Tool "{v0}" is not available in the current edition',
  'Инструмент "{v0}" не разрешён для текущего запуска':
    'Tool "{v0}" is not allowed for the current execution',
  'Пробный прогон (dryRun): мутирующий инструмент "{v0}" пропущен':
    'Dry run (dryRun): mutating tool "{v0}" skipped',
  'Некорректный slug навыка: "{v0}"': 'Invalid skill slug: "{v0}"',
  'Навык "{v0}" не найден': 'Skill "{v0}" not found',

  // MCP Reference Code Mode section (apps/api/src/mcp/reference.ts)
  '- **Включение:** передайте query-параметр `?mode=code` или HTTP-заголовок `X-MCP-Mode: code` (обычный `POST /api/mcp` остаётся полностью обратно совместимым).':
    '- **Enabling:** pass query parameter `?mode=code` or HTTP header `X-MCP-Mode: code` (standard `POST /api/mcp` remains fully backward-compatible).',
  '- **Экономия контекста (>95% токенов):** `tools/list` в Code Mode возвращает ровно **2 инструмента** (`search_tools` и `execute`, ~2 КБ JSON) вместо полного каталога из {count} инструментов.':
    '- **Context savings (>95% tokens):** `tools/list` in Code Mode returns exactly **2 tools** (`search_tools` and `execute`, ~2 KB JSON) instead of the full catalog of {count} tools.',
  '- **`search_tools`:** поиск инструментов (и подключённых навыков) по запросу, группе или флагу `readOnlyOnly`. Фильтрация по `allowedTools`, `mcp_access_policy` и редакции выполняется до поиска и подсчёта — скрытые инструменты никогда не раскрываются.':
    '- **`search_tools`:** search tools (and connected skills) by query, group, or `readOnlyOnly` flag. Filtering by `allowedTools`, `mcp_access_policy`, and edition runs before search and counting — hidden tools are never disclosed.',
  '- **`execute`:** запуск тела async JS-функции в одноразовой изолированной WebAssembly-песочнице QuickJS (без доступа к сети, ФС, `process.env` и Node API). Внутри доступны `await erp.call(tool, args)`, `erp.tools`, `console.log` и навыки `erp.listSkills()` / `erp.runSkill()`. При `dryRun: true` чтение работает штатно, write-инструменты с `dry_run` принудительно получают `dry_run: true`, а остальные write-вызовы отклоняются (403).':
    '- **`execute`:** runs an async JS function body in a single-use isolated QuickJS WebAssembly sandbox (no network, filesystem, `process.env`, or Node API access). Exposes `await erp.call(tool, args)`, `erp.tools`, `console.log`, and `erp.listSkills()` / `erp.runSkill()` skills. With `dryRun: true`, reads run normally, write tools supporting `dry_run` receive `dry_run: true` automatically, and other write calls are rejected (403).',
  '- **Лимиты QuickJS-WASM:** память {memMb} МБ (макс. {maxMemMb} МБ), стек {stackKb} КБ, таймаут {timeoutS} с (макс. {maxTimeoutS} с), до {maxCalls} вызовов `erp.call` (макс. {maxAllowedCalls}), размер кода и результата до {maxResultKb} КБ, логи до {maxLogKb} КБ.':
    '- **QuickJS-WASM limits:** memory {memMb} MB (max {maxMemMb} MB), stack {stackKb} KB, timeout {timeoutS}s (max {maxTimeoutS}s), up to {maxCalls} `erp.call` invocations (max {maxAllowedCalls}), code and result size up to {maxResultKb} KB, logs up to {maxLogKb} KB.',
  '- **Единая безопасность и аудит:** каждый вызов `erp.call(...)` проходит тот же конвейер `invokeMcpTool` (редакция, права ключа, RBAC, PostgreSQL RLS, `idempotencyKey` и запись в `mcp_action_log`), что и прямой MCP-вызов; сам запуск логируется как `code_execute` / `code_search_tools`.':
    '- **Unified security and audit:** every `erp.call(...)` passes through the same `invokeMcpTool` pipeline (edition, API key permissions, RBAC, PostgreSQL RLS, `idempotencyKey`, and `mcp_action_log` auditing) as a direct MCP call; the execution itself is logged as `code_execute` / `code_search_tools`.',

  // Helpdesk reply access & ticket handling refusals
  'Нет права отвечать клиенту': 'No permission to reply to the customer',
  'Перед ответом откройте обращение заново': 'Reopen the ticket before replying',
  'Проверьте адрес отправителя и настройку отправки с ящика линии поддержки':
    'Check the sender address and outgoing mail configuration for the support line mailbox',
  'Нет входящего сообщения с доступным каналом ответа': 'No inbound message with an available reply channel',
  'Обращение ведёт {v0} — попросите передать его вам':
    'This ticket is handled by {v0} — ask them to reassign it to you',
  'Пользователь {v0}': 'User {v0}',
};
