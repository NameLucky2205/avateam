// Final domain English translation shard (nested template decompositions & extra UI keys).

export const EN_WEB_EXTRA: Readonly<Record<string, string>> = {
  ' — время реакции {reaction}': ' — response time {reaction}',
  'Обращение №{id} ваше{suffix}': 'Ticket #{id} is assigned to you{suffix}',
  'Поставлена на удаление{who}{at}': 'Marked for deletion{who}{at}',
  'Срок действия истёк{day}, а договор всё ещё «Действующий» — проверьте условия до выставления счетов':
    'Expired{day}, yet contract is still "Active" — verify terms before invoicing',
  'нет статуса': 'no status',
  'прежний': 'previous',
  ' за {v0}': ' in {v0}',
  'проверено {v0} экранов{v1}': 'checked {v0} screens{v1}',
  ' в бэклоге': ' in backlog',
  'без причины': 'no reason given',
  ' · идёт до {v0}': ' · active until {v0}',
  ' · идёт': ' · active',
  'свой': 'custom',
  'выполнена': 'done',
  'следующий спринт': 'next sprint',
  'доска': 'board',
  'ошибка сервера': 'server error',
  'вкл': 'on',
  'выкл': 'off',
  'Карточка снята с доски. Задача осталась в закрытом проекте «{v0}»':
    'Card removed from board. The task remains in the closed project "{v0}"',
  'А,Б,В,Г,Д,Е,Ж,З': 'A,B,C,D,E,F,G,H',
  'Задача встанет на доску другого проекта; её проект останется «{v0}».':
    'Task will be placed on another project\'s board; its project remains "{v0}".',
  'коллега': 'teammate',
  '{v0} · во входящих с {v1}': '{v0} · in inbox since {v1}',
  '{v0} · во входящих': '{v0} · in inbox',
  ', отменено {v0}': ', cancelled {v0}',
  'В спринтах {v0}: на людях {v1}, без исполнителя {v2}{v3}.':
    'In sprints {v0}: assigned {v1}, unassigned {v2}{v3}.',
  ': в очки это не вошло': ': not counted in story points',
  'Убрать доступ: {v0}': 'Revoke access: {v0}',
  'недоступный сотрудник №{v0}': 'unavailable user #{v0}',
  '{v0} · в работе {v1} из {v2}': '{v0} · in progress {v1} of {v2}',
  '{v0} · в работе {v1}': '{v0} · in progress {v1}',
  'Апдейт {v0}: {v1}': 'Update {v0}: {v1}',
  ' — больше не работает, выберите другого': ' — no longer active, choose another',
  ' · обновлена {v0}': ' · updated {v0}',
  'Собирается сама из релиза{v0}{v1}': 'Auto-generated from release{v0}{v1}',
  '{v0} (осталось: {v1})': '{v0} (remaining: {v1})',
  'перегруз снизится до {v0}': 'overload will drop to {v0}',
  'перегруз уйдёт': 'overload will clear',
  '{v0} может взять ещё {v1} · {v2}': '{v0} can take {v1} more · {v2}',
  'Взято {v0} из {v1}: {v2}': 'Taken {v0} of {v1}: {v2}',
  'ничего': 'nothing',
  'закрытых спринтов ещё нет': 'no closed sprints yet',
  'закрытых недель ещё нет': 'no closed weeks yet',
  'за спринт, среднее по {v0}': 'per sprint, avg over {v0}',
  'за неделю, среднее по {v0}': 'per week, avg over {v0}',
  ', перегруз {v0}': ', overload {v0}',
  '{v0} → станет {v1}{v2}': '{v0} → becomes {v1}{v2}',
  '{v0} вне спринтов{v1}': '{v0} outside sprints{v1}',
  ', {v0} в работе': ', {v0} in progress',
  '{v0} ждёт {v1}{v2}': '{v0} waiting on {v1}{v2}',
  ' — больше, чем берёт команда': ' — more than team capacity',
  'не делаем: {v0}': 'dropped: {v0}',
  'Письмо поставлено в отправку: {v0} и копия': 'Email queued to send: {v0} and CC',
  'Письмо поставлено в отправку: {v0}': 'Email queued to send: {v0}',
  ', не удалось: {v0}': ', failed: {v0}',
  'Объединено дублей: {v0}{v1}': 'Merged duplicates: {v0}{v1}',
  ' · опаздывает': ' · delayed',
  ' · ошибка': ' · error',
  'последней загрузки': 'last sync',
  'Карта: размер кружка по числу записей, цвет по худшему состоянию оплаты':
    'Map: bubble size by record count, color by worst payment status',
  'Карта: размер кружка по сумме, цвет по худшему состоянию оплаты':
    'Map: bubble size by amount, color by worst payment status',
  'Сумма сделки {v0}, а счетов по договору в 1С нет. Счёт выставляется в 1С и появится здесь после загрузки; договор связывается по номеру и ИНН клиента.':
    'Deal amount is {v0}, but no invoices for this contract were found in 1C. Invoices are issued in 1C and appear here after sync; contracts match by number and company Tax ID (INN).',
  'Сумма сделки {v0}, а счетов по договору в 1С нет. Счёт выставляется в 1С и появится здесь после загрузки; договор связывается по номеру и ИНН «{v1}».':
    'Deal amount is {v0}, but no invoices for this contract were found in 1C. Invoices are issued in 1C and appear here after sync; contracts match by number and Tax ID (INN) "{v1}".',
  'Договор собирается из шаблона, а для сделок нет ни одного действующего. Добавьте его в настройках — после этого договор сформируется прямо отсюда.':
    'Contracts are generated from a template, but no active template is configured for deals. Add one in Settings to generate contracts directly from here.',
  'Договор собирается из шаблона, а для договоров нет ни одного действующего. Добавьте его в настройках — после этого договор сформируется прямо отсюда.':
    'Contracts are generated from a template, but no active template is configured for contracts. Add one in Settings to generate contracts directly from here.',
  'Срок был {v0}, ждём {v1}, получено {v2}.': 'Due {v0}, awaiting {v1}, received {v2}.',
  'Срок был {v0}, ждём {v1}, оплат по счёту в 1С нет.':
    'Due {v0}, awaiting {v1}, no invoice payments recorded in 1C.',
  'Ждём {v0}, срок {v1}. Оплата появится здесь после загрузки из 1С.':
    'Awaiting {v0}, due {v1}. Payment will appear here after syncing from 1C.',
  'Ждём {v0}. Оплата появится здесь после загрузки из 1С.':
    'Awaiting {v0}. Payment will appear here after syncing from 1C.',
  'Счёт № {v0} на {v1}, оплатить до {v2}': 'Invoice #{v0} for {v1}, due {v2}',
  'Счёт № {v0} на {v1}': 'Invoice #{v0} for {v1}',
  'Поступила оплата {v0} по счёту № {v1}': 'Payment received {v0} for invoice #{v1}',
  'Поступила оплата {v0}': 'Payment received {v0}',
  'Договор 1С № {v0} от {v1}': '1C Contract #{v0} dated {v1}',
  'Договор 1С № {v0}': '1C Contract #{v0}',
  'привязано вручную': 'linked manually',
  'отвязано вручную': 'unlinked manually',
  'Договор № {v0} от {v1}': 'Contract #{v0} dated {v1}',
  'Договор № {v0}': 'Contract #{v0}',
  'без темы': '(no subject)',
  'Отправить. Письмо {v0} сек. ждёт в «Исходящих» — его можно остановить':
    'Send. The email waits {v0}s in Outbox and can be cancelled',
  'Отправить. Письмо уйдёт сразу': 'Send. The email will be sent immediately',
  'Правило для {v0} сохранено: «{v1}». Обновлено писем: {v2}':
    'Rule for {v0} saved: "{v1}". Emails updated: {v2}',
  'Правило для {v0} сохранено: «{v1}»; действует для новых писем':
    'Rule for {v0} saved: "{v1}"; applies to new emails',
  'Правило для {v0} сохранено: «{v1}». Отмечено писем: {v2}':
    'Rule for {v0} saved: "{v1}". Emails tagged: {v2}',
  'ошибка сети': 'network error',
  'Источник: {v0} — {v1}': 'Source: {v0} — {v1}',
  'Источник: {v0}': 'Source: {v0}',
  'Поставить «{v0}» на удаление?': 'Mark "{v0}" for deletion?',
  'Обращение ваше{suffix}': 'Ticket is assigned to you{suffix}',
  'У подзадачи «{v0}» нет завершающего статуса — закройте её вручную. Ничего не изменено.':
    'Subtask "{v0}" has no final status — close it manually. Nothing was changed.',
  '{v0} из {v1} / {v2}': '{v0} of {v1} / {v2}',
  'без-названия': 'untitled',
  '{v0} «{v1}» снова на своём месте; в ленте записи видно, кто вернул её из Корзины':
    '{v0} "{v1}" has been restored; the record feed shows who restored it from Trash',
  '«{v0}» снова на своём месте; в ленте записи видно, кто вернул её из Корзины':
    '"{v0}" has been restored; the record feed shows who restored it from Trash',
  ' · приём выключен': ' · intake paused',
  'устройство': 'device',
  'Вид договора: partner — Партнёрский договор; nda — NDA':
    'Contract type: partner — Partnership Agreement; nda — NDA',
  'до {count}': 'up to {count}',
  'Папка «{name}»': 'Folder "{name}"',
  ' · полка «{name}»': ' · shelf "{name}"',
  'Фильтр «{name}» · найдено:': 'Filter "{name}" · found:',
  'Найдено задач:': 'Tasks found:',
  'неизвестен': 'unknown',
  'Перейти к основному содержимому': 'Skip to main content',
  ', непрочитанных: {v0}': ', unread: {v0}',
  'Команда (не применяется здесь)': 'Team (does not apply here)',
  'Ширина карточки задачи': 'Task card width',
  'Потяните или используйте стрелки ←/→, чтобы изменить ширину; двойной щелчок — как было':
    'Drag or use ←/→ arrow keys to resize; double-click to reset',
  'Поиск проекта': 'Search projects',
  'Поиск по системе': 'Search workspace',
  'Укажите комментарий к переходу': 'Enter a transition comment',
  'Обязательный комментарий к смене статуса…': 'Required status transition comment…',
  'Приближается срок SLA': 'SLA deadline approaching',
  'Выход релиза': 'Release published',
  'Исправление в релизе': 'Fix included in release',
  'Ознакомление со статьёй БЗ': 'Knowledge base article acknowledgement',
  'Статья БЗ устарела': 'Knowledge base article outdated',
  'Проверка статьи БЗ': 'Knowledge base article review',
  'Запрос статьи в БЗ': 'Knowledge base article request',
  'Сценарий автоматизации': 'Automation workflow',
  'Закрыть как спам': 'Close as spam',
  'Переход в выбранный статус запрещён правилами переходов':
    'Transition to the selected status is not allowed by status transition rules',
  'Для этого перехода требуется комментарий. Он будет записан в ленту.':
    'A comment is required for this transition. It will be added to the activity feed.',
  'У выбранных записей ({v0}) есть неоплаченные счета. Завершить их?':
    'Selected records ({v0}) have unpaid invoices. Complete them anyway?',
  'Поиск записей': 'Search records',
  'Не удалось загрузить разговор': 'Failed to load conversation',
  'Email, телефоны, ИНН, СНИЛС и реквизиты были замаскированы перед отправкой в ИИ-модель и восстановлены локально (152-ФЗ)':
    'Emails, phone numbers, tax IDs, personal IDs, and banking details were redacted before sending to the AI model and restored locally',
  'Защищено ПДн:': 'PII redacted:',
  'Вопрос ассистенту': 'Ask the assistant',
  'К репорту уже приложено {v0} файлов — уберите один, чтобы записать экран':
    '{v0} files are already attached to this report — remove one to record your screen',
  'Clipboard API недоступен': 'Clipboard API is unavailable',
  'Отозвать токен «{v0}»?': 'Revoke token "{v0}"?',
  'Внешний стенд или расширение с этим токеном больше не сможет отправлять багрепорты.':
    'An external environment or browser extension using this token will no longer be able to submit bug reports.',
  'Только токен «{v0}» ({v1}…). Уже отправленные репорты сохранятся.':
    'Only token "{v0}" ({v1}…). Previously submitted bug reports will be preserved.',
  'Восстановить отозванный токен нельзя — при необходимости выпустите новый.':
    'A revoked token cannot be restored — issue a new one if needed.',
  'Персональные токены для отправки багрепортов с внешних стендов и из браузерного расширения.':
    'Personal tokens for submitting bug reports from external environments and the browser extension.',
  'Не удалось загрузить список сотрудников': 'Failed to load team members list',
  'Поиск в событиях': 'Search events',
  'Автор события': 'Event author',
  'эскалация SLA': 'SLA escalation',
  'просрочка SLA': 'SLA breach',
  'предупреждение SLA': 'SLA warning',
  'Дисциплина': 'Discipline',
  'Оценка (SP)': 'Estimate (SP)',
  'Критерии приёмки': 'Acceptance criteria',
  'Срок SLA': 'SLA deadline',
  'Эскалация SLA': 'SLA escalation',
  'Линия поддержки': 'Support tier',
  'Область': 'Area',
  'Вероятность': 'Probability',
  'Дата следующего контакта': 'Next contact date',
  'Бюджет': 'Budget',
  'Предупреждение SLA': 'SLA warning',
  'назначение исполнителя': 'assignee change',
  'баг-репорт': 'bug report',
  'каскадное обновление': 'cascade update',
  'обработка обращения': 'ticket handling',
  'качество данных': 'data quality',
  'запрос на удаление': 'deletion request',
  'уведомление об исправлении': 'fix notification',
  'сравнение документов': 'document comparison',
  'формирование документа': 'document generation',
  'обновление документооборота': 'document workflow update',
  'эскалация в разработку': 'escalated to engineering',
  'создано из обращения': 'created from ticket',
  'повторное обращение': 'follow-up ticket',
  'ответственный поддержки': 'support owner',
  'идея принята': 'idea accepted',
  'разбор входящих': 'intake triage',
  'итоги встречи': 'meeting outcomes',
  'объединение записей': 'records merged',
  'смена типа записи': 'record type changed',
  'смена ответственного': 'owner changed',
  'правка страницы': 'page edited',
  'роли проекта': 'project roles',
  'повтор задачи': 'task recurrence',
  'создана регрессия': 'regression created',
  'связана регрессия': 'regression linked',
  'переоткрыта регрессия': 'regression reopened',
  'перенос из релиза': 'release carryover',
  'закрытие бэклога релиза': 'release backlog closed',
  'причина возврата': 'return reason',
  'изменение объёма': 'scope change',
  'спам': 'spam',
  'внеплановая задача спринта': 'unplanned sprint task',
  'линия поддержки': 'support tier',
  'создание из шаблона': 'created from template',
  'корзина': 'trash',
  'отзыв по версии': 'version feedback',
  'Удалить источник{v0} из базы знаний?': 'Delete source{v0} from knowledge base?',
  'Источник будет удалён из базы знаний этого ИИ-агента.':
    'The source will be removed from this AI agent\'s knowledge base.',
  'Только выбранный источник; остальные источники и настройки агента не меняются.':
    'Only the selected source; other sources and agent settings remain unchanged.',
  'Восстановления нет; сохраните текст источника заранее.':
    'Cannot be undone; save the source text beforehand.',
  'Название нового агента': 'New agent name',
  'Удалить значение «{v0}»?': 'Delete value "{v0}"?',
  'Значение исчезнет из выпадающих списков этого справочника.':
    'This value will be removed from dropdowns for this directory.',
  'Выбранное значение справочника; сохранённые в записях значения могут потерять привязку.':
    'Only the selected directory value; existing record values may lose their link.',
  'Значение можно добавить заново, но прежний идентификатор не восстановится.':
    'You can add the value again, but the original ID will not be restored.',
  'Название нового справочника': 'New directory name',
  'Новое значение справочника': 'New directory value',
  'Обычный MCP': 'Standard MCP',
  'Code Mode (−97% токенов)': 'Code Mode (−97% tokens)',
  'Режим подключения MCP': 'MCP connection mode',
  'Code Mode передаёт клиенту всего два компактных мета-инструмента и выполняет JavaScript-сценарии в изолированной песочнице QuickJS-WASM.':
    'Code Mode exposes just two compact meta-tools to the client and runs JavaScript scripts inside an isolated QuickJS-WASM sandbox.',
  'Конфигурация MCP-клиента (JSON)': 'MCP client configuration (JSON)',
  'JSON-конфигурация': 'JSON configuration',
  'Копировать JSON': 'Copy JSON',
  'Покинуть страницу без сохранения изменений?': 'Leave page without saving changes?',
  'Несохранённые изменения политики доступа к MCP будут потеряны.':
    'Unsaved changes to the MCP access policy will be lost.',
  'Черновик настроек на вкладке «Доступ».': 'Draft settings on the "Access" tab.',
  'Нажмите «Отмена», чтобы остаться и сохранить изменения.':
    'Click "Cancel" to stay and save your changes.',
  'Уйти без сохранения': 'Leave without saving',
  'Чтение и запись': 'Read & write',
  'Укажите название навыка.': 'Enter a skill name.',
  'Slug должен содержать 2–64 символа: строчные латинские буквы, цифры, «-» и «_».':
    'Slug must be 2–64 characters: lowercase Latin letters, digits, "-" and "_".',
  'Введите JavaScript-код навыка.': 'Enter JavaScript code for the skill.',
  'Навык «{v0}» создан': 'Skill "{v0}" created',
  'Навык «{v0}» обновлён': 'Skill "{v0}" updated',
  'Удалить навык «{v0}»?': 'Delete skill "{v0}"?',
  'Навык «{v0}» будет удалён из аккаунта и перестанет запускаться через erp.runSkill.':
    'Skill "{v0}" will be deleted from the account and can no longer be invoked via erp.runSkill.',
  'Сохранённые навыки Code Mode организации.': 'Organization saved Code Mode skills.',
  'Сохраните исходный код навыка заранее, чтобы при необходимости создать его заново.':
    'Save the skill source code beforehand if you may need to recreate it later.',
  'Навык удалён': 'Skill deleted',
  'Входные параметры input должны быть JSON-объектом, например {"limit": 10}.':
    'The input parameters must be a JSON object, e.g. {"limit": 10}.',
  'Некорректный JSON во входных параметрах input.': 'Invalid JSON in input parameters.',
  'Выполнить навык «{v0}» в боевом режиме?': 'Run skill "{v0}" in live mode?',
  'Навык выполнит реальные операции записи и может изменить рабочие данные.':
    'This skill will perform real write operations and may modify live workspace data.',
  'Навык «{v0}» (режим «Чтение и запись»).': 'Skill "{v0}" (Read & write mode).',
  'Изменения, внесённые инструментами записи, автоматически не откатываются.':
    'Changes made by write tools are not automatically rolled back.',
  'Навык «{v0}» выполнен': 'Skill "{v0}" executed',
  'Результат скопирован': 'Result copied',
  'Не удалось скопировать результат': 'Failed to copy result',
  'Навыки Code Mode': 'Code Mode Skills',
  'Управление навыками': 'Manage skills',
  'Новый навык': 'New skill',
  'Сохранённые JavaScript-сценарии для песочницы QuickJS-WASM. Их можно запускать вручную здесь или вызывать из MCP Code Mode через':
    'Saved JavaScript scripts for the QuickJS-WASM sandbox. Run them manually here or invoke them from MCP Code Mode via',
  'Редактор навыка Code Mode': 'Code Mode skill editor',
  'Редактирование навыка': 'Edit skill',
  'Закрыть редактор': 'Close editor',
  'Название навыка': 'Skill title',
  'Сводка просроченных задач': 'Overdue tasks summary',
  'Slug (идентификатор для erp.runSkill)': 'Slug (identifier for erp.runSkill)',
  'Slug навыка': 'Skill slug',
  'Режим доступа': 'Access mode',
  'Режим навыка': 'Skill mode',
  'Требуемые инструменты (через запятую)': 'Required tools (comma-separated)',
  'Требуемые инструменты': 'Required tools',
  'Требуемые инструменты · {v0}': 'Required tools · {v0}',
  'Выбрано инструментов: {v0}': 'Selected tools: {v0}',
  'Выбрать из каталога (необязательно)': 'Select from catalog (optional)',
  'Поиск инструмента навыка': 'Search skill tools',
  'Фильтр инструментов...': 'Filter tools...',
  'Инструмент навыка {v0}': 'Skill tool {v0}',
  'Подходящих инструментов не найдено.': 'No matching tools found.',
  'Описание навыка': 'Skill description',
  'Что делает навык и какие поля принимает в input':
    'What this skill does and what fields it accepts in input',
  'JavaScript-код (тело async-функции, доступны erp, input, console)':
    'JavaScript code (async function body; erp, input, and console are available)',
  'Код навыка': 'Skill code',
  'Создать навык': 'Create skill',
  'Не удалось загрузить навыки.': 'Failed to load skills.',
  'Запусков: {v0}': 'Runs: {v0}',
  'Последний запуск: {v0}': 'Last run: {v0}',
  'Ещё не запускался': 'Never run yet',
  'Автор: {v0}': 'Author: {v0}',
  'Действия с навыком {v0}': 'Actions for skill {v0}',
  'Запуск навыка «{v0}»': 'Run skill "{v0}"',
  'Входные параметры (JSON)': 'Input parameters (JSON)',
  'Безопасный прогон (dryRun)': 'Safe dry run (dryRun)',
  'Безопасный прогон (dryRun) — не выполнять мутирующие записи':
    'Safe dry run (dryRun) — block mutating write operations',
  'Запустить навык': 'Run skill',
  'Пробный прогон': 'Dry run',
  'Вызовов: {v0} · {v1} мс · {v2} Б': 'Calls: {v0} · {v1} ms · {v2} B',
  'Журнал console.log': 'console.log output',
  'Вызовы инструментов': 'Tool calls',
  '{v0} мс': '{v0} ms',
  'Загружаем навыки…': 'Loading skills…',
  'Сохранённых навыков пока нет. Нажмите «Новый навык», чтобы создать первый сценарий.':
    'No saved skills yet. Click "New skill" to create your first script.',
  'Сделать статус «{v0}» активным?': 'Make status "{v0}" active?',
  'Сделать статус «{v0}» неактивным?': 'Make status "{v0}" inactive?',
  'Статус снова станет рабочим (активным) в списках, фильтрах и отчётах.':
    'The status will become an open (active) workflow state again in lists, filters, and reports.',
  'Статус станет завершающим (неактивным) — записи в нём перестанут считаться открытыми.':
    'The status will become a terminal (inactive) state — records in it will no longer count as open.',
  'Все записи этого типа объекта в выбранном статусе.':
    'All records of this object type currently in the selected status.',
  'Повторно нажмите на состояние статуса, чтобы вернуть прежний режим.':
    'Click the status state again to restore the previous setting.',
  'Сделать активным': 'Make active',
  'Сделать неактивным': 'Make inactive',
  'Статус «{v0}» снова активен': 'Status "{v0}" is active again',
  'Статус «{v0}» переведён в неактивные': 'Status "{v0}" marked as inactive',
  'Перенести статус «{v0}» в архив?': 'Archive status "{v0}"?',
  'Вернуть статус «{v0}» из архива?': 'Restore status "{v0}" from archive?',
  'Статус перестанет предлагаться для выбора в карточках и массовых операциях.':
    'The status will no longer appear as an option in record cards and bulk actions.',
  'Статус снова появится в списке выбора в карточках и массовых операциях.':
    'The status will appear again as an option in record cards and bulk actions.',
  'Существующие записи в этом статусе сохранят его без изменений.':
    'Existing records in this status will keep it unchanged.',
  'Нажмите на метку архива повторно, чтобы переключить обратно.':
    'Click the archive badge again to toggle it back.',
  'Вернуть в выбор': 'Restore to options',
  'Статус «{v0}» перенесён в архив': 'Status "{v0}" archived',
  'Статус «{v0}» возвращён в выбор': 'Status "{v0}" restored to options',
  'SLA-лимит (мин) для статуса {v0}': 'SLA limit (min) for status {v0}',
  'WIP-лимит для статуса {v0}': 'WIP limit for status {v0}',
  'Не удалось загрузить переходы статусов': 'Failed to load status transitions',
  'Убрать «{v0}» из команды{v1}?': 'Remove "{v0}" from team{v1}?',
  'Сотрудник потеряет доступ к записям, ограниченным этой командой.':
    'The member will lose access to records restricted to this team.',
  'Участие «{v0}» в выбранной команде.': 'Membership of "{v0}" in the selected team.',
  'Участника можно снова добавить в команду в любой момент.':
    'You can add the member back to the team at any time.',
  'Название новой команды': 'New team name',
  'Одноразовый показ секрета вебхука': 'One-time webhook secret reveal',
  'Скрыть секрет': 'Hide secret',
  'Показать секрет': 'Show secret',
  'Списать': 'Write off',
  'Задача выполнена: {v0}': 'Task completed: {v0}',
  'Выполнить задачу: {v0}': 'Complete task: {v0}',
  'Сделать вид «{v0}» общим для команды': 'Share view "{v0}" with the team',
  'Цвет шапки: {v0}': 'Header color: {v0}',
  'Вернуть задачу в работу': 'Reopen task',
  'Подзадача выполнена': 'Subtask completed',
  'Удалить поставку «{v0}»?': 'Delete delivery "{v0}"?',
  'Запись о поставке, её чек-лист и инструкция будут удалены.':
    'The delivery record, its checklist, and instructions will be deleted.',
  'Только поставка «{v0}». Связанные задачи и релиз не изменяются.':
    'Only delivery "{v0}". Linked tasks and the release remain unchanged.',
  'Восстановления нет — поставку придётся завести заново.':
    'Cannot be undone — the delivery will have to be created again.',
  'Удалить обещание «{v0}»?': 'Delete commitment "{v0}"?',
  'Обещание заказчику будет удалено из списка контроля сроков.':
    'The customer commitment will be removed from deadline tracking.',
  'Только обещание «{v0}». Связанная задача остаётся в работе.':
    'Only commitment "{v0}". The linked task remains active.',
  'Восстановления нет — обещание придётся добавить заново.':
    'Cannot be undone — the commitment will have to be added again.',
  'Обещаний под риском или просрочено': 'Commitments at risk or overdue',
  'Убрать логотип проекта «{v0}»?': 'Remove logo for project "{v0}"?',
  'Логотип проекта будет удалён, вместо него появится цветной значок с инициалами.':
    'The project logo will be removed and replaced with a colored initials badge.',
  'Только логотип этого проекта.': 'Only this project\'s logo.',
  'Логотип можно загрузить заново из файла.': 'You can upload a new logo file anytime.',
  'Название снимка плана': 'Plan snapshot name',
  'Убрать «{v0}» из избранного': 'Remove "{v0}" from favorites',
  'Выбранный продукт': 'Selected product',
  'Все проекты (доски, спринты и загрузка — «{v0}»)':
    'All projects (boards, sprints, and workload — "{v0}")',
  'Все проекты (доски, спринты и загрузка — по выбранному продукту)':
    'All projects (boards, sprints, and workload — selected product)',
  'Изменить ширину панели проектов и досок': 'Resize projects and boards sidebar',
  'Потяните или используйте стрелки ←/→, чтобы изменить ширину панели проектов и досок':
    'Drag or use ←/→ arrow keys to resize the projects and boards sidebar',
  'Снять согласование макета?': 'Revoke design approval?',
  'Отметка о согласовании дизайна будет снята, статус вернётся к «Макет не согласован».':
    'Design approval will be cleared and status will revert to "Design not approved".',
  'Только эта задача. Ссылка на Figma и привязанная задача дизайна сохранятся.':
    'Only this task. The Figma link and linked design task remain intact.',
  'Макет можно согласовать повторно в любой момент.':
    'The design can be re-approved at any time.',
  'Нет доступа к странице вики': 'No access to wiki page',
  'Убрать блок доски': 'Remove board block',
  'Свернуть «{v0}»': 'Collapse "{v0}"',
  'Развернуть «{v0}»': 'Expand "{v0}"',
  'Действия со страницей «{v0}»': 'Actions for page "{v0}"',
  'Скрыть открытые задачи: {v0}': 'Hide open tasks: {v0}',
  'Показать открытые задачи: {v0}': 'Show open tasks: {v0}',
  'Удалить пункт повестки?': 'Delete agenda item?',
  'Пункт повестки будет удалён из протокола совещания.':
    'The agenda item will be removed from the meeting minutes.',
  'Только выбранный пункт повестки.': 'Only the selected agenda item.',
  'Восстановления нет — пункт придётся добавить заново.':
    'Cannot be undone — the item will have to be added again.',
  'Удалить запись из итогов совещания?': 'Delete meeting outcome item?',
  'Поручение или решение будет удалено из протокола.':
    'The action item or decision will be removed from the minutes.',
  'Только эта запись в протоколе; уже созданные задачи и ADR не удаляются.':
    'Only this minutes entry; already created tasks and ADRs are not deleted.',
  'Восстановления нет — запись придётся добавить заново.':
    'Cannot be undone — the entry will have to be added again.',
  'Разделы совещаний по проекту': 'Project meeting sections',
  'Комментарий исчезнет из обсуждения страницы.':
    'The comment will be removed from the page discussion.',
  'Только выбранный комментарий.': 'Only the selected comment.',
  'Восстановления нет.': 'Cannot be undone.',
  'Изменить иконку статьи': 'Change article icon',
  'Цвет иконки {v0}': 'Icon color {v0}',
  'Объединить {v0} ({v1}, в Корзину уйдёт {v2})?':
    'Merge {v0} ({v1}, {v2} will move to Trash)?',
  'Для этого перехода требуется комментарий к смене этапа':
    'This transition requires a stage-change comment',
  'Выберите этап': 'Select stage',
  'Открыть карточку контрагента: {v0}': 'Open counterparty card: {v0}',
  'Открыть сделку или договор #{v0}': 'Open deal or contract #{v0}',
  'Доходы {v0}, расходы {v1} — по начислению, из БДР':
    'Revenue {v0}, expenses {v1} — accrual basis from P&L',
  'Доступ для команды {v0}': 'Access for team {v0}',
  'Удалить набор новичка «{v0}»?': 'Delete onboarding pack "{v0}"?',
  'Набор статей исчезнет из списка обучения новичков.':
    'The article pack will be removed from the onboarding list.',
  'Набор «{v0}» ({v1}). Сами статьи базы знаний не удаляются.':
    'Pack "{v0}" ({v1}). The knowledge base articles themselves are not deleted.',
  'Восстановления нет — набор придётся собрать заново.':
    'Cannot be undone — the pack will have to be assembled again.',
  'Всегда ставить метку': 'Always apply label',
  'Нет доступного поля ответа': 'No reply field available',
  'Удалено записей: {v0}, не удалось: {v1}': 'Deleted records: {v0}, failed: {v1}',
  'Не удалось удалить записи ({v0})': 'Failed to delete records ({v0})',
  'Уйти со страницы без сохранения?': 'Leave page without saving?',
  'Несохранённые изменения в статье будут потеряны.':
    'Unsaved changes to the article will be lost.',
  'Только текущий черновик статьи в редакторе.':
    'Only the current article draft in the editor.',
  'Нажмите «Отмена», чтобы остаться в редакторе и сохранить правки.':
    'Click "Cancel" to stay in the editor and save your changes.',
  'Добавить на дашборд': 'Add to dashboard',
  'Выберите часовой пояс': 'Select timezone',
  'Браузер заблокировал открытие вкладки. Разрешите всплывающие окна для этого сайта.':
    'The browser blocked opening a new tab. Allow pop-ups for this site.',
  'Не удалось открыть документацию API': 'Failed to open API documentation',
  'Снять секрет «{v0}» у репозитория {v1}?': 'Clear secret "{v0}" from repository {v1}?',
  'Персональный секрет репозитория будет удалён; начнут действовать общие настройки из окружения сервера.':
    'The repository-specific secret will be removed; server environment defaults will apply instead.',
  'Репозиторий {v0}/{v1}.': 'Repository {v0}/{v1}.',
  'Задайте новый секрет в редактировании репозитория.':
    'Set a new secret in the repository editor.',
  'SSL/TLS для сервера входящих (IMAP)': 'SSL/TLS for incoming server (IMAP)',
  'SSL/TLS для сервера исходящих (SMTP)': 'SSL/TLS for outgoing server (SMTP)',
  'IP-адрес или подсеть CIDR': 'IP address or CIDR subnet',
  'Метка адреса': 'Address label',
  'устройстве': 'device',
  'Завершить сессию на «{v0}»?': 'Revoke session on "{v0}"?',
  'Выбранный вход будет завершён — на этом устройстве придётся войти заново.':
    'The selected session will be ended — signing in again will be required on that device.',
  'Сессия с IP {v0}. Текущая вкладка остаётся в системе.':
    'Session from IP {v0}. Your current tab will stay signed in.',
  'Отменить нельзя: войдите на устройстве снова.':
    'Cannot be undone: sign in again on the device.',
  'Удалить тег «{v0}»?': 'Delete tag "{v0}"?',
  'Тег будет удалён из справочника и перестанет предлагаться в подсказках.':
    'The tag will be removed from the directory and stop appearing in suggestions.',
  'Только справочник тегов — в записях этот тег не используется.':
    'Only the tag directory — this tag is not used on any records.',
  'Добавьте тег с тем же названием и цветом повторно.':
    'Add a tag with the same name and color again.',
  'Цвет нового тега': 'New tag color',
  'Название нового тега': 'New tag name',
  'Цвет тега {v0}': 'Tag color {v0}',
  'Название тега {v0}': 'Tag name {v0}',
  'Удалить тег {v0}': 'Delete tag {v0}',
  'Тег используется в {v0} записях. По умолчанию он уберётся только из справочника, а в карточках останется.':
    'This tag is used on {v0} records. By default it is removed only from the directory and kept on existing cards.',
  'Снять тег со всех записей': 'Remove tag from all records',
  'Также снять тег с записей ({v0})': 'Also remove tag from records ({v0})',
  'Изменит карточки, в которых стоит этот тег.':
    'Modifies record cards that currently have this tag.',
  'Снять и удалить': 'Remove and delete',
  'Поиск по демо-реестру': 'Search demo registry',
  'Это действие уже выполнено': 'This action has already been executed',
  'Адрес не найден': 'Address not found',
  'Поиск доступных MCP-инструментов ERP (и сохранённых навыков) по запросу, группе или режиму чтения. Возвращает только разрешённые текущему ключу инструменты и их схемы.':
    'Search available ERP MCP tools (and saved skills) by query, group, or read-only mode. Returns only tools and schemas allowed for the current API key.',
  'Поисковый запрос (рус./лат., имя инструмента, категория или параметр)':
    'Search query (tool name, category, parameter, or keywords)',
  'Группа: records, wiki, contracts, planning, agent, bugs, activity, mail, mail_rules':
    'Group: records, wiki, contracts, planning, agent, bugs, activity, mail, mail_rules',
  'Только инструменты чтения без изменений в БД':
    'Read-only tools only (no database mutations)',
  'Включать inputSchema (по умолчанию true; false для краткого обзора)':
    'Include inputSchema (default true; false for a compact overview)',
  'Максимум результатов (по умолчанию 10, до 25)':
    'Maximum results (default 10, up to 25)',
  'Выполнить JS-скрипт в изолированной QuickJS-WASM песочнице. Доступны await erp.call(name, args), erp.tools, console.log и навыки erp.listSkills()/runSkill() при наличии. Фильтруйте и агрегируйте данные в JS перед return.':
    'Run a JS script in an isolated QuickJS-WASM sandbox. Supports await erp.call(name, args), erp.tools, console.log, and erp.listSkills()/runSkill() when enabled. Filter and aggregate data in JS before returning.',
  'Тело async JS-функции (поддерживает await и return)':
    'Async JS function body (supports await and return)',
  'Режим проверки: чтение работает, write-инструменты с dry_run получают dry_run=true, прочие write блокируются (403)':
    'Dry-run mode: read tools execute, write tools supporting dry_run receive dry_run=true, other write tools are blocked (403)',
  'Поле "query" длиннее 200 символов': 'Field "query" exceeds 200 characters',
  'Поле "group" длиннее 60 символов': 'Field "group" exceeds 60 characters',
  'Вызов инструментов недоступен внутри search_tools':
    'Tool execution is not available inside search_tools',
  'Поле "timeoutMs" должно быть положительным числом миллисекунд':
    'Field "timeoutMs" must be a positive number of milliseconds',
  'Slug должен содержать 2–64 символа: строчные латинские буквы, цифры, дефис или подчёркивание, начиная с буквы или цифры':
    'Slug must be 2–64 characters: lowercase Latin letters, digits, hyphens, or underscores, starting with a letter or digit',
  'Название навыка не должно превышать 160 символов':
    'Skill title must not exceed 160 characters',
  'Укажите название навыка': 'Enter a skill title',
  'Код навыка не может быть пустым': 'Skill code cannot be empty',
  'Передайте хотя бы одно поле для обновления навыка':
    'Provide at least one field to update the skill',
  'Неверный идентификатор навыка': 'Invalid skill ID',
  'Навыки Code Mode доступны только сотрудникам':
    'Code Mode skills are available to staff members only',
  'Создание и изменение навыков с записью доступно администратору или сотруднику с правами на инструменты записи':
    'Creating or editing read-write skills requires an administrator or write-tool permissions',
  'Код навыка содержит недопустимые нулевые байты':
    'Skill code contains invalid null bytes',
  'Не удалось загрузить созданный навык': 'Failed to load created skill',
  'Навык не найден': 'Skill not found',
  'Редактировать навык может только его автор, администратор или владелец':
    'Only the skill author, an administrator, or the owner can edit this skill',
  'Удалять навык может только его автор, администратор или владелец':
    'Only the skill author, an administrator, or the owner can delete this skill',
  'Текущий ключ имеет права только на чтение и не может сохранить навык с записью':
    'The current API key is read-only and cannot save a read-write skill',
  'Организация ограничила доступ к MCP. Обратитесь к администратору.':
    'Your organization has restricted MCP access. Contact an administrator.',
  'Инструмент "{tool}" не разрешён политикой MCP':
    'Tool "{tool}" is not allowed by MCP policy',
  'авто-отключён': 'auto-disabled',
  'Отключён автоматически {v0} после серии сбоев ({v1})':
    'Auto-disabled {v0} after repeated failures ({v1})',
  'Последняя ошибка: {v0}': 'Last error: {v0}',
  'Ошибок подряд: {v0}': 'Consecutive failures: {v0}',
  'Включить снова': 'Re-enable',
  '{name} (неактивен)': '{name} (inactive)',
  'Сотрудник №{id} (недоступен)': 'Employee #{id} (unavailable)',
  'Недопустимая дата для расчёта SLA': 'Invalid date for SLA calculation',
  'MCP-ключ не разрешает создание записей': 'MCP key does not permit creating records',
  'слишком много отличий или превышено время сверки PDF — проверьте документ вручную или приложите .docx':
    'too many differences or PDF comparison timed out — review the document manually or attach a .docx',
  'не удалось завершить точную сверку — проверьте документ вручную':
    'could not complete exact comparison — review the document manually',
  'В правиле «{rule}» указан недоступный сотрудник {user}':
    'Rule "{rule}" references unavailable employee {user}',
  'В правиле «{rule}» указан неактивный сотрудник {user} — уберите его или отключите правило':
    'Rule "{rule}" references inactive employee {user} — remove them or disable the rule',
  'В правиле «{rule}» указан недоступный ответственный {user}':
    'Rule "{rule}" references unavailable escalation owner {user}',
  'В правиле «{rule}» указан неактивный ответственный {user} — выберите другого или отключите правило':
    'Rule "{rule}" references inactive escalation owner {user} — choose another or disable the rule',
  'В настройках операторов указан недоступный сотрудник {user}':
    'Operator settings reference unavailable employee {user}',
  'В настройках операторов указан неактивный сотрудник {user}':
    'Operator settings reference inactive employee {user}',
  'Текущий ключ имеет права только на чтение и не может сохранять или изменять навыки':
    'The current API key is read-only and cannot save or modify skills',
  'Нельзя объединить запись с её подзадачей: выберите другую целевую запись':
    'Cannot merge a record into its own subtask: choose a different target record',
  'Навык требует инструменты, недоступные текущему пользователю: {v0}':
    'Skill requires tools unavailable to the current user: {v0}',
  'Текущий ключ не разрешает инструменты, указанные в requiredTools: {v0}':
    'The current API key does not allow the tools specified in requiredTools: {v0}',
  'Текущий ключ не может перезаписать навык с более широкими правами ({v0})':
    'The current API key cannot overwrite a skill with broader permissions ({v0})',
  'Изменить родительский проект у вас не получится — обратитесь к администратору':
    'You cannot change the parent project — contact an administrator',
  'Ключ {v0} уже используется другим проектом':
    'Key {v0} is already used by another project',
  'Запись удалена по истечении срока хранения':
    'Recording deleted after retention period expired',
  'Планировщик включён. Следующий запуск: {v0}':
    'Planner enabled. Next run: {v0}',
  'Заполните название и текст у всех шаблонов или удалите незаполненные':
    'Fill in the title and body for all templates or remove incomplete ones',
  '— значение —': '— value —',
  '— очистить —': '— clear —',
  'Значения через запятую': 'Comma-separated values',
  'Укажите значения через запятую — они сохранятся списком.':
    'Enter comma-separated values — they will be saved as a list.',
  'Укажите числовой ID записи или подстановку':
    'Enter a numeric record ID or template placeholder',
  'Число, напр. 100': 'Number, e.g. 100',
  'В JSON-теле спецсимволы экранируются автоматически.':
    'Special characters in JSON bodies are escaped automatically.',
  'Запись разговора удалена по истечении срока хранения':
    'Call recording was deleted after the retention period expired',
  'Поисковый запрос слишком длинный: не больше {v0} символов':
    'Search query is too long: at most {v0} characters',
  'В поисковом запросе не больше {v0} слов':
    'Search query supports at most {v0} words',
  'Правило привязано к конкретному ящику и не может применяться к другому ящику':
    'This rule is bound to a specific mailbox and cannot be applied to another mailbox',
  'День месяца должен быть целым числом от 1 до 31':
    'Day of month must be an integer from 1 to 31',
  'Некорректная дата следующего запуска': 'Invalid next run date',
  'Показаны первые {v0} из {v1}. Для остальных ({v2}) применится общее решение: {v3}.':
    'Showing first {v0} of {v1}. For the remaining ({v2}), the bulk decision will apply: {v3}.',
  'Причина для остальных ({v0}):': 'Reason for the remaining ({v0}):',
  'Не удалось загрузить статьи вики и БЗ: {v0}':
    'Failed to load wiki and KB articles: {v0}',
  'Не удалось загрузить статьи вики и БЗ': 'Failed to load wiki and KB articles',
  'Добавить к ред. {v0}': 'Add to rev. {v0}',
  'Новая ред. {v0}': 'New rev. {v0}',
  'ред. {v0}': 'rev. {v0}',
  'История запросов ({v0})': 'Request history ({v0})',
  'Режим запроса ознакомления': 'Acknowledgement request mode',
  'Показаны первые {v0} из {v1} статей с оценками (итоги посчитаны по всем).':
    'Showing first {v0} of {v1} rated articles (totals include all articles).',
  'Нельзя изменить скрытую задачу дизайна — нет доступа к связанной задаче':
    'Cannot change a hidden design task — no access to the linked task',
  'Статус замысла с принятым решением менять нельзя':
    'Cannot change the status of an already decided idea',
  'Событие уже обработано, сейчас обрабатывается или не найдено':
    'Event is already processed, currently processing, or not found',
  'Адрес почтового ящика не может быть пустым.':
    'Mailbox address cannot be empty.',
  'Ответственный за агента': 'Agent owner',
  'формула: {v0}': 'formula: {v0}',
  'Процент': 'Percentage',
  'Формула сохранена. Пересчитано записей: {v0}, остальные обновляются в фоне':
    'Formula saved. Recalculated records: {v0}, the rest are updating in the background',
  'Формула сохранена. Пересчитано записей: {v0}':
    'Formula saved. Recalculated records: {v0}',
  'Вычисляемое поле сохранено': 'Calculated field saved',
  'Формула': 'Formula',
  'После сохранения существующие записи этого типа будут автоматически пересчитаны.':
    'After saving, existing records of this type will be recalculated automatically.',
  'Тип результата': 'Result type',
  'Название;Исполнители;Срок\nЗадача 1;Иван Петров;30.12.2026 10:00':
    'Title;Assignees;Due\nTask 1;John Doe;30.12.2026 10:00',
  'Название;Начало;Срок\nВстреча 1;30.12.2026 10:00;30.12.2026 11:00':
    'Title;Start;Due\nMeeting 1;30.12.2026 10:00;30.12.2026 11:00',
  'Для задач также укажите колонки «Исполнители» и «Срок».':
    'For tasks, also include the "Assignees" and "Due" columns.',
  'Для встреч также укажите колонку «Начало» (при необходимости «Срок»).':
    'For meetings, also include the "Start" column (and "Due" if needed).',
  'Выберите поле для измерения (группировки).':
    'Select a field for the dimension (grouping).',
  'Выберите поле для колонок сводной таблицы.':
    'Select a field for pivot table columns.',
  'Мин:': 'Min:',
  'Адрес почтового ящика не может быть пустым': 'Mailbox address cannot be empty',
  'Недопустимое значение поля «{v0}»: в справочнике нет значений':
    'Invalid value for field "{v0}": the directory has no values',
  'Оператор {op} не поддерживается для набора значений':
    'Operator {op} is not supported for multi-select values',
  'Найдено несколько сотрудников «{v0}» — укажите логин или email':
    'Multiple employees found for "{v0}" — specify login or email',
  'Поле «{v0}» должно быть датой': 'Field "{v0}" must be a valid date',
  'Поле «{v0}» должно быть значением да/нет':
    'Field "{v0}" must be a yes/no value',
  'Открытые задачи (я постановщик)': 'Open tasks (created by me)',
  'Срок сегодня (я постановщик)': 'Due today (created by me)',
  'Просрочено — всего (я постановщик)': 'Overdue — total (created by me)',
  'Открытые задачи (наблюдаю)': 'Open tasks (watching)',
  'Срок сегодня (наблюдаю)': 'Due today (watching)',
  'Просрочено — всего (наблюдаю)': 'Overdue — total (watching)',
  'Показана часть групп. Итог посчитан по всем данным, а не только по показанным.':
    'Only part of the groups is shown. The total is calculated across all data, not just the shown rows.',
  'Сохранённая метрика относится к другому типу объекта':
    'The saved metric belongs to a different object type',
  'Название команды слишком длинное': 'Team name is too long',
  'Некорректный идентификатор команды': 'Invalid team ID',
  'Команда с таким названием уже существует':
    'A team with this name already exists',
  'Этот логин уже используется для входа. Укажите другой логин':
    'This login is already used to sign in. Choose a different login',
  'В файле слишком много строк: не больше {v0}':
    'The file has too many rows: at most {v0}',
  'Назначение исполнителей доступно только сотрудникам':
    'Assigning employees is available to staff only',
  'Сотрудник отключён — назначить нельзя: {v0}':
    'Employee is disabled and cannot be assigned: {v0}',
  'Найдено несколько сотрудников «{v0}» — укажите логин или ID':
    'Multiple employees found for "{v0}" — specify login or ID',
  'Укажите корректное число': 'Enter a valid number',
  'Поле «{v0}» обязательно': 'Field "{v0}" is required',
  'Список значений не задан': 'No options configured',
  'ID записи справочника': 'Directory item ID',
  'Файлы можно прикрепить в карточке после создания':
    'Files can be attached in the record card after creation',
  'Укажите корректные дату и время для поля «{v0}»':
    'Enter a valid date and time for field "{v0}"',
  'Запись получит пометку «На удаление» и исчезнет из рабочих списков, воронки, отчётов и напоминаний. Она останется доступна по прямой ссылке и в фильтре «На удаление», пока её не удалит тот, у кого есть право удаления.':
    'The record will be marked "Pending deletion" and removed from working lists, funnel, reports, and reminders. It remains accessible by direct link and in the "Pending deletion" filter until deleted by someone with delete permissions.',
  'Несохранённые изменения в описании будут потеряны.':
    'Unsaved changes in the description will be lost.',
  'Только несохранённый текст описания текущей записи.':
    'Only the unsaved description text of the current record.',
  'Нажмите «Отмена», чтобы остаться в редакторе и повторить сохранение.':
    'Click "Cancel" to stay in the editor and retry saving.',
  'Поля записи ещё не загружены': 'Record fields have not finished loading yet',
  'Не удалось подготовить запись к печати':
    'Failed to prepare the record for printing',
  'Написать ответ или заметку…': 'Write a reply or note…',
  'Написать комментарий…': 'Write a comment…',
  'Свернуть поле ввода': 'Collapse comment input',
  'Не удалось получить описание записи': 'Failed to load record description',
  'Печатная форма: {v0}': 'Printable view: {v0}',
  'Тег «{v0}» уже существует': 'Tag "{v0}" already exists',
  'Изменения сохранены, но не удалось обновить карточку':
    'Changes were saved, but the card could not be refreshed',
  'Число месяца (пусто — как у даты завершения)':
    'Day of month (empty — same as completion date)',
  'По этому файлу сформирован документ — сначала удалите документ во вкладке «Документы»':
    'A document was generated from this file — delete the document in the "Documents" tab first',
  'Восстановить задачу может только её постановщик или администратор':
    'Only the task creator or an administrator can restore a task',
  'Вас назначили ответственным ({type}): «{title}»':
    'You were assigned as responsible ({type}): "{title}"',
  'Вас назначили ответственным: «{title}»':
    'You were assigned as responsible: "{title}"',
  'Удалять чужое вложение может только разбирающий или администратор':
    'Only the assignee or an administrator can delete another user\'s attachment',
  'Нет прав на удаление вложения из связанной задачи':
    'No permission to delete the attachment from the linked task',
  'У вложения есть версии, загруженные другим пользователем':
    'This attachment has versions uploaded by another user',
  'Некорректный код валюты: ожидается 3-буквенный код ISO 4217':
    'Invalid currency code: expected a 3-letter ISO 4217 code',
  'По умолчанию (настройка сервера)': 'Default (server setting)',
  'Мок (тестовая заглушка)': 'Mock (test stub)',
  'Подписант взят из карточки контрагента. Измените поле, если нужен другой.':
    'Signatory was loaded from the counterparty card. Edit the field if another person is needed.',
  'У банка в справочнике не указан корр. счёт — при смене БИК прежний корр. счёт карточки будет очищен.':
    'The bank directory has no correspondent account — changing the BIK will clear the previous correspondent account on the card.',
  'БИК и счёт сохранятся как введены; при смене БИК прежние название банка и корр. счёт будут очищены, заполните их в карточке контрагента.':
    'BIK and account will be saved as entered; changing the BIK will clear the previous bank name and correspondent account — fill them in on the counterparty card.',
  'Справочник банков не подключён: при смене БИК прежние название банка и корр. счёт будут очищены, заполните их в карточке контрагента.':
    'Bank directory is not connected: changing the BIK will clear the previous bank name and correspondent account — fill them in on the counterparty card.',
  'документы в {v0} — сальдо 1С хранится в рублях, сверьте по курсу':
    'documents in {v0} — 1C balance is stored in RUB, reconcile at the exchange rate',
  'у документов не указана валюта — сверьте с 1С вручную':
    'documents have no currency specified — reconcile with 1C manually',
  '{v0} (у клиента есть документы в другой валюте; сальдо 1С в рублях)':
    '{v0} (client has documents in another currency; 1C balance is in RUB)',
  '· отдельно ERP по другим валютам:':
    '· separate ERP totals in other currencies:',
  'валюта не указана': 'currency not specified',
  'сальдо 1С в RUB': '1C balance in RUB',
  'не сверяется с RUB': 'not reconciled against RUB',
  'Настройки не загружены. Повторите загрузку, чтобы изменить их.':
    'Settings failed to load. Reload before making changes.',
  'Шаблон недоступен для генерации':
    'Template is unavailable for generation',
  'Поле "discipline" должно быть строкой: {v0}':
    'Field "discipline" must be a string: {v0}',
  'Предложенное действие не найдено': 'Proposed action not found',
  'Это действие уже выполняется': 'This action is already in progress',
  'У банка «{v0}» в справочнике не указан корр. счёт — проверьте реквизиты контрагента.':
    'Bank "{v0}" has no correspondent account in the directory — check the counterparty bank details.',
  'Шаблон выключен — генерация по нему недоступна':
    'Template is disabled — document generation is unavailable',
  'Шаблон предназначен для другого типа записей':
    'Template is intended for a different record type',
  'Не удалось сохранить изображение — повторите попытку':
    'Failed to save image — please try again',
  'Результат скрипта не сериализуется в JSON: {v0}':
    'Script result is not JSON-serializable: {v0}',
  'Запись #{v0} уже отмечена как дубль записи #{v1}. У дубля может быть только один оригинал.':
    'Record #{v0} is already marked as a duplicate of record #{v1}. A duplicate can only have one original.',
  'Нельзя создать цикл дублей: запись #{v0} уже отмечена как дубль записи #{v1}.':
    'Cannot create a duplicate cycle: record #{v0} is already marked as a duplicate of record #{v1}.',
  'Нельзя указать дубль как оригинал: запись #{v0} сама является дублем записи #{v1}. Свяжите с оригиналом #{v1}.':
    'Cannot set a duplicate as original: record #{v0} is itself a duplicate of record #{v1}. Link to original #{v1} instead.',
  'Запись #{v0} уже является оригиналом для дубля #{v1}. Сначала перепривяжите её дубли к #{v2}.':
    'Record #{v0} is already the original for duplicate #{v1}. Re-link its duplicates to #{v2} first.',
  'Осталось пунктов чек-листа: {v0}. Завершите их перед закрытием задачи':
    'Checklist items remaining: {v0}. Complete them before closing the task',
  'Правило типа или проекта запрещает закрывать задачу с открытыми подзадачами. Сначала завершите подзадачи':
    'Type or project policy forbids closing a task with open subtasks. Complete the subtasks first',
  'Среди подзадач есть недоступная вам — закрыть задачу вместе с ней может её постановщик или администратор':
    'One of the subtasks is inaccessible to you — only its author or an administrator can close the task together with it',
  'нет прав': 'no permission',
  'без валюты': 'no currency',
  'Архивирование счетов уже выполняется':
    'Invoice archiving is already in progress',
  'Нельзя указать дубль как оригинал: запись #{v0} сама является дублем другой записи.':
    'Cannot set a duplicate as original: record #{v0} is itself a duplicate of another record.',
  'Запись #{v0} уже является оригиналом для другого дубля. Сначала перепривяжите её дубли к #{v1}.':
    'Record #{v0} is already the original for another duplicate. Re-link its duplicates to #{v1} first.',
  'Некорректные параметры отслеживания действия':
    'Invalid action tracking parameters',
  'Параметры подтверждаемого действия не совпадают с предложением ассистента':
    'Confirmed action parameters do not match the assistant proposal',
  'Предложение устарело. Повторите запрос ассистенту.':
    'The proposal has expired. Ask the assistant again.',
  'Не удалось отклонить действие': 'Failed to reject action',
  'Было': 'Before',
  'Станет': 'After',
  'По умолчанию': 'Default',
  'Мок (офлайн-заглушка)': 'Mock (offline stub)',
  'агент №': 'agent #',
  'предложение №': 'proposal #',
  'Провайдеры моделей: YAR_ERP, Pantheon и внешние. Модель по умолчанию, проверка связи.':
    'Model providers: YAR_ERP, Pantheon, and external providers. Default model and connection testing.',
  'Провайдер добавлен': 'Provider added',
  'Провайдер сохранён': 'Provider saved',
  'Провайдер по умолчанию: {v0}': 'Default provider: {v0}',
  'Выключить провайдера «{v0}»?': 'Disable provider "{v0}"?',
  'Ассистент и агенты перестанут обращаться к этой модели. Если она была по умолчанию, будет использован следующий доступный вариант.':
    'The assistant and agents will stop using this model. If it was the default, the next available option will be used.',
  'Провайдер {v0}, модель {v1}.': 'Provider {v0}, model {v1}.',
  'Нажмите «Включить» у этого провайдера.': 'Click "Enable" on this provider.',
  'Провайдер выключен': 'Provider disabled',
  'Провайдер включён': 'Provider enabled',
  'Удалить провайдера «{v0}»?': 'Delete provider "{v0}"?',
  'Провайдер и его ключ будут удалены. Агенты, привязанные к нему, перейдут на провайдера по умолчанию.':
    'The provider and its key will be deleted. Agents bound to it will fall back to the default provider.',
  'Отменить удаление нельзя — провайдера придётся добавить заново.':
    'Deletion cannot be undone — you will have to add the provider again.',
  'Провайдер удалён': 'Provider deleted',
  'Ключ снят': 'Key removed',
  'Связи нет': 'No connection',
  'вызов инструментов текстом': 'text tool calling',
  'вызов инструментов поддерживается': 'tool calling supported',
  'вызов инструментов не обнаружен': 'tool calling not detected',
  'Связь есть. Модель: {v0}. {v1}. Задержка: {v2} мс.':
    'Connected. Model: {v0}. {v1}. Latency: {v2} ms.',
  'Провайдер агента сохранён': 'Agent provider saved',
  'Провайдеры ИИ': 'AI providers',
  'Добавить провайдера': 'Add provider',
  'Модель по умолчанию отвечает в ассистенте. Отдельному ИИ-агенту можно назначить своего провайдера. Изменения действуют сразу, без перезапуска.':
    'The default model answers in the assistant. Each AI agent can be assigned its own provider. Changes take effect immediately without restart.',
  'Провайдер по умолчанию не выбран — используется модель из окружения сервера.':
    'No default provider selected — using the model from server environment.',
  'Провайдеров пока нет.': 'No providers yet.',
  'Адрес (base URL)': 'Base URL',
  'Ключ API': 'API key',
  'Температура (0..2)': 'Temperature (0..2)',
  'Максимум токенов ответа': 'Max response tokens',
  'Таймаут, мс': 'Timeout, ms',
  'Вызов инструментов': 'Tool calling',
  'Структурный (tool_calls)': 'Structured (tool_calls)',
  'Текстом в ответе': 'Text in response',
  'Разрешить рассуждения модели': 'Allow model reasoning',
  'Внешний провайдер: данные уходят наружу':
    'External provider: data leaves the server',
  'Данные уходят внешнему провайдеру': 'Data is sent to an external provider',
  'внешний': 'external',
  'из окружения сервера': 'from server environment',
  'Проверить связь': 'Test connection',
  'Сделать по умолчанию': 'Set as default',
  'модель': 'model',
  'Ключ API — пусто: не менять': 'API key — leave blank to keep unchanged',
  'Провайдер ИИ-агента': 'AI agent provider',
  'Без выбора агент работает через провайдера по умолчанию.':
    'If unset, the agent uses the default provider.',
  'Провайдер агента': 'Agent provider',
  'Трасса не найдена': 'Trace not found',
  'Сообщение не найдено': 'Message not found',
  'Нужна оценка up или down': 'Rating must be up or down',
  'Нужен номер предложения (proposalId). Инструмент и аргументы из запроса не принимаются.':
    'Proposal ID (proposalId) is required. Tool and args from the request body are not accepted.',
  'Предложение не найдено': 'Proposal not found',
  'Срок предложения истёк. Повторите запрос ассистенту.':
    'Proposal expired. Ask the assistant again.',
  'Это предложение уже обработано': 'This proposal has already been processed',
  'Поле "data" должно быть объектом': 'Field "data" must be an object',
  'Провайдер не найден в реестре': 'Provider not found in registry',
  'providerId должен быть числом или null': 'providerId must be a number or null',
  'Провайдер не найден': 'Provider not found',
};
