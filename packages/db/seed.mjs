// Seed: account, admin, status sets + statuses, object types + fields.
// Idempotent: skips if an account already exists.
import { withClient } from './lib.mjs';
import { hashPassword } from './password.mjs';
import { pickL, resolveSeedCurrency, resolveSeedLocale } from './seed-locale.mjs';

const seedLocale = resolveSeedLocale();
const seedCurrency = resolveSeedCurrency(seedLocale);
const L = (ru, en) => pickL(seedLocale, ru, en);

await withClient(async (c) => {
  const existing = await c.query('SELECT id FROM accounts LIMIT 1');
  if (existing.rowCount) {
    console.log('seed: account exists -> skip');
    return;
  }
  await c.query('BEGIN');
  try {
    const accountId = (await c.query(
      'INSERT INTO accounts (name) VALUES ($1) RETURNING id', ['AVATEAM']
    )).rows[0].id;

    // Пароль admin: в production обязателен явный надёжный ADMIN_PASSWORD (fail-closed);
    // в локальной разработке допускается дефолт 'admin'. Роль owner — полный доступ (RBAC).
    const rawAdminPassword = (process.env.ADMIN_PASSWORD ?? '').trim();
    if (process.env.NODE_ENV === 'production' && (!rawAdminPassword || rawAdminPassword === 'admin')) {
      throw new Error('ADMIN_PASSWORD must be set to a non-default password when NODE_ENV=production');
    }
    const adminHash = await hashPassword(rawAdminPassword || 'admin');
    await c.query(
      `INSERT INTO users (account_id, login, email, name, surname, password_hash, role, type, status)
       VALUES ($1,'admin','admin@avateam.local','Admin','User',$2,'owner','user','active')`,
      [accountId, adminHash]
    );

    // --- helpers ---
    const newStatusSet = async (name, statuses) => {
      const setId = (await c.query(
        'INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id',
        [accountId, name]
      )).rows[0].id;
      const ids = {};
      let pos = 0;
      for (const s of statuses) {
        ids[s.key] = (await c.query(
          `INSERT INTO statuses (status_set_id, key, name, color, active, is_initial, position)
           VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [setId, s.key, s.name, s.color || '#7f7f7f', s.active !== false, !!s.initial, pos++]
        )).rows[0].id;
      }
      return { setId, ids };
    };
    const newObjectType = async (key, name, base, statusSetId) =>
      (await c.query(
        `INSERT INTO object_types (account_id, key, name, base, status_set_id, position)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [accountId, key, name, base, statusSetId ?? null, 0]
      )).rows[0].id;
    const defaultFieldSet = L('Общий', 'General');
    const addFields = async (objectTypeId, fields) => {
      let pos = 0;
      for (const f of fields) {
        await c.query(
          `INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [accountId, objectTypeId, f.key, f.name, f.type, JSON.stringify(f.options || {}), f.set || defaultFieldSet, pos++]
        );
      }
    };

    // --- status sets ---
    const taskSet = await newStatusSet(L('Базовый процесс задачи', 'Default Task Workflow'), [
      { key: 'new', name: L('Новая', 'New'), color: '#3d85c6', initial: true },
      { key: 'in_progress', name: L('В работе', 'In Progress'), color: '#f0ad4e' },
      { key: 'review', name: L('На проверке', 'In Review'), color: '#8e44ad' },
      { key: 'done', name: L('Выполнена', 'Done'), color: '#5a9e4f', active: false },
      { key: 'cancelled', name: L('Отменена', 'Cancelled'), color: '#999999', active: false }
    ]);
    const dealSet = await newStatusSet(L('Воронка продаж', 'Sales Pipeline'), [
      { key: 'new', name: L('Новая', 'New'), color: '#3d85c6', initial: true },
      { key: 'processing', name: L('Обработка', 'Qualification'), color: '#4bacc6' },
      { key: 'offer', name: L('Коммерческое предложение', 'Proposal'), color: '#f0ad4e' },
      { key: 'demo', name: L('Демонстрация платформы', 'Platform Demo'), color: '#8064a2' },
      { key: 'won', name: L('Успешно', 'Won'), color: '#5a9e4f', active: false },
      { key: 'lost', name: L('Неуспешно', 'Lost'), color: '#c0504d', active: false }
    ]);
    const contractSet = await newStatusSet(L('Регистрация договоров', 'Contract Lifecycle'), [
      { key: 'draft', name: L('Черновик', 'Draft'), color: '#bbbbbb', initial: true },
      { key: 'creating', name: L('Создание договора', 'Drafting'), color: '#3d85c6' },
      { key: 'signing', name: L('Передан на подписание', 'Pending Signature'), color: '#f0ad4e' },
      { key: 'tzi', name: L('ТЗИ', 'Security Review'), color: '#4bacc6' },
      { key: 'uc', name: L('УЦ', 'Legal / CA'), color: '#8064a2' },
      { key: 'active', name: L('Действующий', 'Active'), color: '#5a9e4f' },
      { key: 'expired', name: L('Истёк', 'Expired'), color: '#b45309', active: false },
      { key: 'finished', name: L('Завершён', 'Completed'), color: '#777777', active: false }
    ]);

    // --- графы переходов статусов по умолчанию (статусы = процесс, а не метки) ---
    const addTransitions = async (setId, ids, pairs) => {
      for (const [f, t] of pairs) {
        if (!ids[f] || !ids[t]) continue;
        await c.query(
          'INSERT INTO status_transitions (status_set_id, from_status_id, to_status_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
          [setId, ids[f], ids[t]]
        );
      }
    };
    await addTransitions(dealSet.setId, dealSet.ids, [
      ['new', 'processing'], ['processing', 'offer'], ['offer', 'demo'], ['demo', 'won'],
      ['new', 'lost'], ['processing', 'lost'], ['offer', 'lost'], ['demo', 'lost'],
      ['won', 'processing'], ['lost', 'processing'],
    ]);
    await addTransitions(taskSet.setId, taskSet.ids, [
      ['new', 'in_progress'], ['new', 'review'], ['new', 'done'], ['new', 'cancelled'],
      ['in_progress', 'new'], ['in_progress', 'review'], ['in_progress', 'done'], ['in_progress', 'cancelled'],
      ['review', 'in_progress'], ['review', 'done'], ['review', 'cancelled'], ['review', 'new'],
      ['done', 'in_progress'], ['done', 'new'], ['done', 'review'],
      ['cancelled', 'new'], ['cancelled', 'in_progress'],
    ]);
    await addTransitions(contractSet.setId, contractSet.ids, [
      ['draft', 'creating'], ['draft', 'signing'], ['draft', 'active'],
      ['creating', 'draft'], ['creating', 'signing'], ['creating', 'active'],
      ['signing', 'draft'], ['signing', 'creating'], ['signing', 'tzi'], ['signing', 'uc'], ['signing', 'active'],
      ['tzi', 'signing'], ['tzi', 'uc'], ['tzi', 'active'],
      ['uc', 'signing'], ['uc', 'tzi'], ['uc', 'active'],
      ['active', 'signing'], ['active', 'expired'], ['active', 'finished'],
      ['expired', 'active'], ['expired', 'finished'],
      ['finished', 'active'],
    ]);

    // --- object types + fields ---
    await newObjectType('task', L('Задача', 'Task'), 'task', taskSet.setId);
    // Миграции идут до появления первого аккаунта: системный тип встречи
    // и новые поля должны создаваться и на чистой базе (#60751/#60760/#60762).
    const meetingOt = await newObjectType('meeting', L('Встреча', 'Meeting'), 'task', null);
    await addFields(meetingOt, [
      { key: 'location', name: L('Место или ссылка', 'Location or Link'), type: 'string' },
      { key: 'all_day', name: L('Весь день', 'All Day'), type: 'checkbox' },
    ]);
    const leadOt = await newObjectType('lead', L('Лид', 'Lead'), 'task', null);
    await addFields(leadOt, [
      { key: 'source', name: L('Источник', 'Source'), type: 'string' },
      { key: 'email', name: 'Email', type: 'string' },
      { key: 'phone', name: L('Телефон', 'Phone'), type: 'string' },
    ]);

    const dealOt = await newObjectType('deal', L('Сделка', 'Deal'), 'task', dealSet.setId);
    await addFields(dealOt, [
      { key: 'amount', name: L('Сумма сделки', 'Deal Amount'), type: 'money', options: { currency: seedCurrency, min: 0 } },
      { key: 'subject', name: L('Предмет договора', 'Scope / Subject'), type: 'text' },
      { key: 'end', name: L('Окончание действия', 'Expiration Date'), type: 'date' },
      { key: 'probability', name: L('Вероятность, %', 'Probability, %'), type: 'number', options: { min: 0, max: 100 } },
      { key: 'next_action', name: L('Следующее действие', 'Next Action'), type: 'text' },
      { key: 'next_contact_date', name: L('Дата следующего касания', 'Next Follow-up Date'), type: 'date', options: { meetingNextContact: true } },
      { key: 'loss_reason', name: L('Причина проигрыша', 'Loss Reason'), type: 'text' },
      { key: 'stagnation_days', name: L('Проверять застой через, дней', 'Stagnation Alert, Days'), type: 'number', options: { integer: true, min: 0, max: 365 } },
      { key: 'interest', name: L('Интерес', 'Interest'), type: 'string' },
      { key: 'source', name: L('Источник', 'Source'), type: 'list', options: {
        values: L(
          ['Вручную', 'Сайт', 'Звонок', 'Telegram', 'WhatsApp', 'Письмо'],
          ['Manual', 'Website', 'Phone Call', 'Telegram', 'WhatsApp', 'Email'],
        ),
      } },
      // Сохраняем резерв ключа для старых клиентов. Итог задаётся этапом (0319).
      { key: 'closed_result', name: L('Сделка завершена', 'Deal Outcome'), type: 'list', options: {
        hidden: true,
        retired: true,
        values: L(
          ['Не завершена', 'Успешно', 'Неуспешно'],
          ['Open', 'Won', 'Lost'],
        ),
      } }
    ]);

    const contractOt = await newObjectType('contract', L('Договор', 'Contract'), 'task', contractSet.setId);
    await addFields(contractOt, [
      { key: 'number', name: L('№ договора', 'Contract #'), type: 'string', options: { noDup: true } },
      { key: 'kind', name: L('Вид договора', 'Contract Type'), type: 'list', options: {
        values: L(
          ['Поставка', 'Услуги', 'Лицензия', 'Сопровождение', 'NDA', 'Партнёрский договор'],
          ['Supply', 'Services', 'License', 'Maintenance & Support', 'NDA', 'Partnership Agreement'],
        ),
      } },
      { key: 'subject', name: L('Предмет договора', 'Subject'), type: 'text' },
      { key: 'start', name: L('Начало действия', 'Effective Date'), type: 'date' },
      { key: 'end', name: L('Окончание действия', 'Expiration Date'), type: 'date' },
      // min — сумма не бывает отрицательной (0165, жучок №119); проверяет сервер.
      { key: 'amount', name: L('Сумма договора', 'Contract Value'), type: 'money', options: { currency: seedCurrency, min: 0 } },
      { key: 'monthly', name: L('Сумма ежемесячной оплаты', 'Monthly Recurring Amount'), type: 'money', options: { currency: seedCurrency } },
      { key: 'has_original', name: L('Оригинал в наличии', 'Signed Original on File'), type: 'checkbox' },
      { key: 'needs_renewal', name: L('Требует продления', 'Needs Renewal'), type: 'checkbox' },
      { key: 'auto_lifecycle', name: L('Автоматически следить за сроком', 'Auto-Track Lifecycle'), type: 'checkbox' },
      // Пусто — по стандарту 5 рабочих дней (миграция 0144, решение владельца 16.10.2026).
      { key: 'payment_days', name: L('Срок оплаты счёта, рабочих дней', 'Payment Terms, Business Days'), type: 'number', options: {
        decimals: 0,
        integer: true,
        min: 0,
        max: 365,
        placeholder: L('5 — по умолчанию', '5 — default'),
      } }
    ]);

    const contactOt = await newObjectType('contact', L('Контакт', 'Contact'), 'contact', null);
    await addFields(contactOt, [
      { key: 'phone', name: L('Телефон', 'Phone'), type: 'phone' },
      { key: 'email', name: 'Email', type: 'email' },
      { key: 'position', name: L('Должность', 'Job Title'), type: 'string' },
      { key: 'group', name: L('Группа', 'Group'), type: 'list', options: {
        values: L(['Клиент', 'Партнёр', 'Поставщик'], ['Customer', 'Partner', 'Vendor']),
      } }
    ]);

    // Миграция 0119 выводит контрагента из уже существующего контакта, а на
    // чистой базе миграции идут раньше сида — поэтому тип и реквизиты заводим здесь.
    const counterpartyDetailsSet = L('Реквизиты', 'Company Details');
    const counterpartyOt = await newObjectType('counterparty', L('Контрагент', 'Company'), 'contact', null);
    await addFields(counterpartyOt, [
      { key: 'phone', name: L('Телефон', 'Phone'), type: 'phone' },
      { key: 'email', name: 'Email', type: 'email' },
      { key: 'kind', name: L('Вид', 'Entity Type'), type: 'list', options: {
        values: L(['Компания', 'ИП'], ['Company', 'Sole Proprietor']),
      } },
      { key: 'inn', name: L('ИНН', 'Tax ID (INN)'), type: 'string', set: counterpartyDetailsSet },
      { key: 'kpp', name: L('КПП', 'Tax Code (KPP)'), type: 'string', set: counterpartyDetailsSet },
      { key: 'ogrn', name: L('ОГРН / ОГРНИП', 'Registration # (OGRN)'), type: 'string', set: counterpartyDetailsSet },
      { key: 'legal_name', name: L('Полное наименование', 'Full Legal Name'), type: 'text', set: counterpartyDetailsSet },
      { key: 'legal_address', name: L('Юридический адрес', 'Registered Address'), type: 'text', set: counterpartyDetailsSet },
      { key: 'ceo', name: L('Руководитель', 'Executive / CEO'), type: 'string', set: counterpartyDetailsSet },
      // Из ЕГРЮЛ — для подписи под типовым договором (миграция 0287).
      { key: 'ceo_post', name: L('Должность руководителя', 'Executive Title'), type: 'string', set: counterpartyDetailsSet },
      // «В лице кого» — для преамбулы договора (миграция 0129).
      { key: 'signer', name: L('Подписант (в лице кого)', 'Authorized Signatory'), type: 'text', set: counterpartyDetailsSet },
      { key: 'party_status', name: L('Статус в ЕГРЮЛ', 'Registry Status'), type: 'list', set: counterpartyDetailsSet, options: {
        values: L(
          ['Действующая', 'Ликвидируется', 'Ликвидирована', 'Банкротство', 'Реорганизуется'],
          ['Active', 'In Liquidation', 'Liquidated', 'Bankrupt', 'Reorganizing'],
        ),
      } },
      { key: 'bank_bik', name: L('БИК банка', 'Bank Routing / BIC'), type: 'string', set: counterpartyDetailsSet },
      { key: 'bank_name', name: L('Банк', 'Bank Name'), type: 'string', set: counterpartyDetailsSet },
      { key: 'bank_account', name: L('Расчётный счёт', 'Bank Account #'), type: 'string', set: counterpartyDetailsSet },
      { key: 'bank_corr', name: L('Корр. счёт', 'Correspondent Account'), type: 'string', set: counterpartyDetailsSet }
    ]);

    const projectSet = await newStatusSet(L('Статусы проекта', 'Project Statuses'), [
      { key: 'active', name: L('Активен', 'Active'), color: '#3d85c6', initial: true },
      { key: 'paused', name: L('На паузе', 'Paused'), color: '#f0ad4e' },
      { key: 'done', name: L('Завершён', 'Completed'), color: '#5a9e4f', active: false },
      { key: 'archived', name: L('Архив', 'Archived'), color: '#777777', active: false }
    ]);
    await newObjectType('project', L('Проект', 'Project'), 'project', projectSet.setId);
    // На чистой базе 0314 выполняется до создания аккаунта. Статус хранит dev_goals.
    await newObjectType('goal', L('Цель', 'Goal'), 'project', null);

    // «Обращение» — служба поддержки (миграция 0090). Та же история, что с
    // контрагентом: миграция заводит тип только аккаунтам, которые уже есть, а
    // на чистой базе аккаунта ещё нет — и все входящие из каналов молча
    // становились задачами, так что тесты очереди обращений проверяли не то.
    // Статусы и лимиты SLA — ровно как в 0090.
    const ticketSetId = (await c.query(
      'INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id',
      [accountId, L('Обращения', 'Support Tickets')]
    )).rows[0].id;
    const ticketStatuses = [
      ['new', L('Новое', 'New'), '#3d85c6', true, 60, true, true],
      ['in_progress', L('В работе', 'In Progress'), '#f0ad4e', false, 240, true, true],
      ['waiting', L('Ждёт клиента', 'Waiting on Customer'), '#9b59b6', false, null, false, true],
      ['resolved', L('Решено', 'Resolved'), '#5cb85c', false, null, false, false],
      ['closed', L('Закрыто', 'Closed'), '#7f7f7f', false, null, false, false],
    ];
    const ticketIds = {};
    for (const [pos, [key, name, color, initial, limit, monitor, active]] of ticketStatuses.entries()) {
      ticketIds[key] = (await c.query(
        `INSERT INTO statuses (status_set_id, key, name, color, is_initial, position,
                               time_limit_minutes, deadline_monitor, active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [ticketSetId, key, name, color, initial, pos, limit, monitor, active]
      )).rows[0].id;
    }
    await addTransitions(ticketSetId, ticketIds, [
      ['new', 'in_progress'], ['new', 'waiting'], ['new', 'resolved'],
      ['in_progress', 'new'], ['in_progress', 'waiting'], ['in_progress', 'resolved'], ['in_progress', 'closed'],
      ['waiting', 'in_progress'], ['waiting', 'resolved'], ['waiting', 'closed'],
      ['resolved', 'in_progress'], ['resolved', 'closed'],
      ['closed', 'in_progress'], ['closed', 'new'],
    ]);
    const ticketOt = (await c.query(
      `INSERT INTO object_types (account_id, key, name, base, icon, status_set_id, position)
       VALUES ($1,'ticket',$2,'task','LifeBuoy',$3,100) RETURNING id`,
      [accountId, L('Обращение', 'Ticket'), ticketSetId]
    )).rows[0].id;
    const ticketFieldSet = L('Обращение', 'Ticket');
    await addFields(ticketOt, [
      { key: 'channel', name: L('Канал', 'Channel'), type: 'list', set: ticketFieldSet,
        options: { values: L(['Telegram', 'WhatsApp', 'MAX', 'E-mail', 'Внутренний'], ['Telegram', 'WhatsApp', 'MAX', 'E-mail', 'Internal']) } },
      { key: 'slaLevel', name: L('Уровень SLA', 'SLA Tier'), type: 'list', set: ticketFieldSet,
        options: { values: L(['Приоритетный', 'Стандартный', 'Базовый'], ['Priority', 'Standard', 'Basic']) } },
      { key: 'support_line', name: L('Линия поддержки', 'Support Tier'), type: 'list', set: ticketFieldSet,
        options: {
          values: ['l1', 'l2'],
          options: [
            { value: 'l1', label: L('1-я линия', 'Tier 1') },
            { value: 'l2', label: L('2-я линия', 'Tier 2') },
          ],
          default: 'l1',
        } },
    ]);

    // Встроенные пресеты ролей RBAC (миграция 0339): на чистой базе миграция идёт
    // раньше сида, поэтому создаём пресеты и их стартовую матрицу прав здесь тоже.
    await c.query(
      `WITH inserted_roles AS (
         INSERT INTO permission_roles (account_id, key, name, kind, active)
         SELECT $1, r.key, r.name, 'custom', true
           FROM (VALUES
             ('dev-role',   $2::text),
             ('support-l1', $3::text),
             ('support-l2', $4::text),
             ('sales-role', $5::text)
           ) AS r(key, name)
         ON CONFLICT (account_id, key) DO NOTHING
         RETURNING id, account_id, key
       ),
       rule_spec(role_key, type_key, can_view, can_create, can_edit, can_delete, row_scope) AS (
         VALUES
           ('dev-role',   'task',         true,  true,  true,  false, 'all'),
           ('dev-role',   'project',      true,  true,  true,  false, 'all'),
           ('dev-role',   'ticket',       true,  false, true,  false, 'team'),
           ('dev-role',   'deal',         false, false, false, false, 'own'),
           ('dev-role',   'lead',         false, false, false, false, 'own'),
           ('dev-role',   'contract',     false, false, false, false, 'own'),
           ('dev-role',   'counterparty', false, false, false, false, 'own'),
           ('dev-role',   'contact',      false, false, false, false, 'own'),
           ('dev-role',   'meeting',      false, false, false, false, 'own'),
           ('dev-role',   'goal',         false, false, false, false, 'own'),
           ('support-l1', 'ticket',       true,  true,  true,  false, 'all'),
           ('support-l1', 'contact',      true,  true,  true,  false, 'all'),
           ('support-l1', 'counterparty', true,  true,  true,  false, 'all'),
           ('support-l1', 'task',         true,  true,  true,  false, 'own'),
           ('support-l1', 'deal',         false, false, false, false, 'own'),
           ('support-l1', 'lead',         false, false, false, false, 'own'),
           ('support-l1', 'contract',     false, false, false, false, 'own'),
           ('support-l1', 'project',      false, false, false, false, 'own'),
           ('support-l1', 'meeting',      false, false, false, false, 'own'),
           ('support-l1', 'goal',         false, false, false, false, 'own'),
           ('support-l2', 'ticket',       true,  true,  true,  false, 'all'),
           ('support-l2', 'contact',      true,  true,  true,  false, 'all'),
           ('support-l2', 'counterparty', true,  true,  true,  false, 'all'),
           ('support-l2', 'task',         true,  true,  true,  false, 'team'),
           ('support-l2', 'project',      true,  false, false, false, 'all'),
           ('support-l2', 'deal',         false, false, false, false, 'own'),
           ('support-l2', 'lead',         false, false, false, false, 'own'),
           ('support-l2', 'contract',     false, false, false, false, 'own'),
           ('support-l2', 'meeting',      false, false, false, false, 'own'),
           ('support-l2', 'goal',         false, false, false, false, 'own'),
           ('sales-role', 'deal',         true,  true,  true,  false, 'team'),
           ('sales-role', 'lead',         true,  true,  true,  false, 'team'),
           ('sales-role', 'contact',      true,  true,  true,  false, 'team'),
           ('sales-role', 'counterparty', true,  true,  true,  false, 'team'),
           ('sales-role', 'contract',     true,  true,  true,  false, 'team'),
           ('sales-role', 'meeting',      true,  true,  true,  false, 'team'),
           ('sales-role', 'task',         true,  true,  true,  false, 'team'),
           ('sales-role', 'ticket',       false, false, false, false, 'own'),
           ('sales-role', 'project',      false, false, false, false, 'own'),
           ('sales-role', 'goal',         false, false, false, false, 'own')
       )
       INSERT INTO permission_role_rules
         (permission_role_id, account_id, object_type_id, can_view, can_create, can_edit, can_delete, row_scope)
       SELECT ir.id, ir.account_id, ot.id, rs.can_view, rs.can_create, rs.can_edit, rs.can_delete, rs.row_scope
         FROM inserted_roles ir
         JOIN rule_spec rs ON rs.role_key = ir.key
         JOIN object_types ot ON ot.account_id = ir.account_id AND ot.key = rs.type_key
       ON CONFLICT (permission_role_id, object_type_id) DO NOTHING`,
      [
        accountId,
        L('Разработчик', 'Developer'),
        L('Техподдержка · 1-я линия', 'Support · Tier 1'),
        L('Техподдержка · 2-я линия', 'Support · Tier 2'),
        L('Менеджер продаж', 'Sales Manager'),
      ]
    );

    await c.query('COMMIT');
    console.log(`seed: done (account, admin, 5 status sets, 10 object types, locale=${seedLocale}, currency=${seedCurrency})`);
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('seed failed:', e.message);
    process.exit(1);
  }
});
