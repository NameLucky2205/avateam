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
};
