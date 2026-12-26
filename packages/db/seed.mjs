// Seed: account, admin, status sets + statuses, object types + fields.
// Idempotent: skips if an account already exists.
import { withClient } from './lib.mjs';
import { hashPassword } from './password.mjs';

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
    const addFields = async (objectTypeId, fields) => {
      let pos = 0;
      for (const f of fields) {
        await c.query(
          `INSERT INTO fields (account_id, object_type_id, key, name, type, options, set_name, position)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [accountId, objectTypeId, f.key, f.name, f.type, JSON.stringify(f.options || {}), f.set || 'Общий', pos++]
        );
      }
    };

    // --- status sets ---
    const taskSet = await newStatusSet('Базовый процесс задачи', [
      { key: 'new', name: 'Новая', color: '#3d85c6', initial: true },
      { key: 'in_progress', name: 'В работе', color: '#f0ad4e' },
      { key: 'review', name: 'На проверке', color: '#8e44ad' },
      { key: 'done', name: 'Выполнена', color: '#5a9e4f', active: false },
      { key: 'cancelled', name: 'Отменена', color: '#999999', active: false }
    ]);
    const dealSet = await newStatusSet('Воронка продаж', [
      { key: 'new', name: 'Новая', color: '#3d85c6', initial: true },
      { key: 'processing', name: 'Обработка', color: '#4bacc6' },
      { key: 'offer', name: 'Коммерческое предложение', color: '#f0ad4e' },
      { key: 'demo', name: 'Демонстрация платформы', color: '#8064a2' },
      { key: 'won', name: 'Успешно', color: '#5a9e4f', active: false },
      { key: 'lost', name: 'Неуспешно', color: '#c0504d', active: false }
    ]);
    const contractSet = await newStatusSet('Регистрация договоров', [
      { key: 'draft', name: 'Черновик', color: '#bbbbbb', initial: true },
      { key: 'creating', name: 'Создание договора', color: '#3d85c6' },
      { key: 'signing', name: 'Передан на подписание', color: '#f0ad4e' },
      { key: 'tzi', name: 'ТЗИ', color: '#4bacc6' },
      { key: 'uc', name: 'УЦ', color: '#8064a2' },
      { key: 'active', name: 'Действующий', color: '#5a9e4f' },
      { key: 'expired', name: 'Истёк', color: '#b45309', active: false },
      { key: 'finished', name: 'Завершён', color: '#777777', active: false }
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
    await newObjectType('task', 'Задача', 'task', taskSet.setId);
    // Миграции идут до появления первого аккаунта: системный тип встречи
    // и новые поля должны создаваться и на чистой базе (#60751/#60760/#60762).
    const meetingOt = await newObjectType('meeting', 'Встреча', 'task', null);
    await addFields(meetingOt, [
      { key: 'location', name: 'Место или ссылка', type: 'string' },
      { key: 'all_day', name: 'Весь день', type: 'checkbox' },
    ]);
    const leadOt = await newObjectType('lead', 'Лид', 'task', null);
    await addFields(leadOt, [
      { key: 'source', name: 'Источник', type: 'string' },
      { key: 'email', name: 'Email', type: 'string' },
      { key: 'phone', name: 'Телефон', type: 'string' },
    ]);

    const dealOt = await newObjectType('deal', 'Сделка', 'task', dealSet.setId);
    await addFields(dealOt, [
      { key: 'amount', name: 'Сумма сделки', type: 'money', options: { currency: 'RUB', min: 0 } },
      { key: 'subject', name: 'Предмет договора', type: 'text' },
      { key: 'end', name: 'Окончание действия', type: 'date' },
      { key: 'probability', name: 'Вероятность, %', type: 'number', options: { min: 0, max: 100 } },
      { key: 'next_action', name: 'Следующее действие', type: 'text' },
      { key: 'next_contact_date', name: 'Дата следующего касания', type: 'date', options: { meetingNextContact: true } },
      { key: 'loss_reason', name: 'Причина проигрыша', type: 'text' },
      { key: 'stagnation_days', name: 'Проверять застой через, дней', type: 'number', options: { integer: true, min: 0, max: 365 } },
      { key: 'interest', name: 'Интерес', type: 'string' },
      { key: 'source', name: 'Источник', type: 'list', options: { values: ['Вручную', 'Сайт', 'Звонок', 'Telegram', 'WhatsApp', 'Письмо'] } },
      // Сохраняем резерв ключа для старых клиентов. Итог задаётся этапом (0319).
      { key: 'closed_result', name: 'Сделка завершена', type: 'list', options: { hidden: true, retired: true, values: ['Не завершена', 'Успешно', 'Неуспешно'] } }
    ]);

    const contractOt = await newObjectType('contract', 'Договор', 'task', contractSet.setId);
    await addFields(contractOt, [
      { key: 'number', name: '№ договора', type: 'string', options: { noDup: true } },
      { key: 'kind', name: 'Вид договора', type: 'list', options: { values: ['Поставка', 'Услуги', 'Лицензия', 'Сопровождение', 'NDA', 'Партнёрский договор'] } },
      { key: 'subject', name: 'Предмет договора', type: 'text' },
      { key: 'start', name: 'Начало действия', type: 'date' },
      { key: 'end', name: 'Окончание действия', type: 'date' },
      // min — сумма не бывает отрицательной (0165, жучок №119); проверяет сервер.
      { key: 'amount', name: 'Сумма договора', type: 'money', options: { currency: 'RUB', min: 0 } },
      { key: 'monthly', name: 'Сумма ежемесячной оплаты', type: 'money', options: { currency: 'RUB' } },
      { key: 'has_original', name: 'Оригинал в наличии', type: 'checkbox' },
      { key: 'needs_renewal', name: 'Требует продления', type: 'checkbox' },
      { key: 'auto_lifecycle', name: 'Автоматически следить за сроком', type: 'checkbox' },
      // Пусто — по стандарту 5 рабочих дней (миграция 0144, решение владельца 16.10.2026).
      { key: 'payment_days', name: 'Срок оплаты счёта, рабочих дней', type: 'number', options: { decimals: 0, integer: true, min: 0, max: 365, placeholder: '5 — по умолчанию' } }
    ]);

    const contactOt = await newObjectType('contact', 'Контакт', 'contact', null);
    await addFields(contactOt, [
      { key: 'phone', name: 'Телефон', type: 'phone' },
      { key: 'email', name: 'Email', type: 'email' },
      { key: 'position', name: 'Должность', type: 'string' },
      { key: 'group', name: 'Группа', type: 'list', options: { values: ['Клиент', 'Партнёр', 'Поставщик'] } }
    ]);

    // Миграция 0119 выводит контрагента из уже существующего контакта, а на
    // чистой базе миграции идут раньше сида — поэтому тип и реквизиты заводим здесь.
    const counterpartyOt = await newObjectType('counterparty', 'Контрагент', 'contact', null);
    await addFields(counterpartyOt, [
      { key: 'phone', name: 'Телефон', type: 'phone' },
      { key: 'email', name: 'Email', type: 'email' },
      { key: 'kind', name: 'Вид', type: 'list', options: { values: ['Компания', 'ИП'] } },
      { key: 'inn', name: 'ИНН', type: 'string', set: 'Реквизиты' },
      { key: 'kpp', name: 'КПП', type: 'string', set: 'Реквизиты' },
      { key: 'ogrn', name: 'ОГРН / ОГРНИП', type: 'string', set: 'Реквизиты' },
      { key: 'legal_name', name: 'Полное наименование', type: 'text', set: 'Реквизиты' },
      { key: 'legal_address', name: 'Юридический адрес', type: 'text', set: 'Реквизиты' },
      { key: 'ceo', name: 'Руководитель', type: 'string', set: 'Реквизиты' },
      // Из ЕГРЮЛ — для подписи под типовым договором (миграция 0287).
      { key: 'ceo_post', name: 'Должность руководителя', type: 'string', set: 'Реквизиты' },
      // «В лице кого» — для преамбулы договора (миграция 0129).
      { key: 'signer', name: 'Подписант (в лице кого)', type: 'text', set: 'Реквизиты' },
      { key: 'party_status', name: 'Статус в ЕГРЮЛ', type: 'list', set: 'Реквизиты', options: { values: ['Действующая', 'Ликвидируется', 'Ликвидирована', 'Банкротство', 'Реорганизуется'] } },
      { key: 'bank_bik', name: 'БИК банка', type: 'string', set: 'Реквизиты' },
      { key: 'bank_name', name: 'Банк', type: 'string', set: 'Реквизиты' },
      { key: 'bank_account', name: 'Расчётный счёт', type: 'string', set: 'Реквизиты' },
      { key: 'bank_corr', name: 'Корр. счёт', type: 'string', set: 'Реквизиты' }
    ]);

    const projectSet = await newStatusSet('Статусы проекта', [
      { key: 'active', name: 'Активен', color: '#3d85c6', initial: true },
      { key: 'paused', name: 'На паузе', color: '#f0ad4e' },
      { key: 'done', name: 'Завершён', color: '#5a9e4f', active: false },
      { key: 'archived', name: 'Архив', color: '#777777', active: false }
    ]);
    await newObjectType('project', 'Проект', 'project', projectSet.setId);
    // На чистой базе 0314 выполняется до создания аккаунта. Статус хранит dev_goals.
    await newObjectType('goal', 'Цель', 'project', null);

    // «Обращение» — служба поддержки (миграция 0090). Та же история, что с
    // контрагентом: миграция заводит тип только аккаунтам, которые уже есть, а
    // на чистой базе аккаунта ещё нет — и все входящие из каналов молча
    // становились задачами, так что тесты очереди обращений проверяли не то.
    // Статусы и лимиты SLA — ровно как в 0090.
    const ticketSetId = (await c.query(
      'INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id', [accountId, 'Обращения']
    )).rows[0].id;
    const ticketStatuses = [
      ['new', 'Новое', '#3d85c6', true, 60, true, true],
      ['in_progress', 'В работе', '#f0ad4e', false, 240, true, true],
      ['waiting', 'Ждёт клиента', '#9b59b6', false, null, false, true],
      ['resolved', 'Решено', '#5cb85c', false, null, false, false],
      ['closed', 'Закрыто', '#7f7f7f', false, null, false, false],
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
       VALUES ($1,'ticket','Обращение','task','LifeBuoy',$2,100) RETURNING id`,
      [accountId, ticketSetId]
    )).rows[0].id;
    await addFields(ticketOt, [
      { key: 'channel', name: 'Канал', type: 'list', set: 'Обращение',
        options: { values: ['Telegram', 'WhatsApp', 'MAX', 'E-mail', 'Внутренний'] } },
      { key: 'slaLevel', name: 'Уровень SLA', type: 'list', set: 'Обращение',
        options: { values: ['Приоритетный', 'Стандартный', 'Базовый'] } },
      { key: 'support_line', name: 'Линия поддержки', type: 'list', set: 'Обращение',
        options: {
          values: ['l1', 'l2'],
          options: [
            { value: 'l1', label: '1-я линия' },
            { value: 'l2', label: '2-я линия' },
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
             ('dev-role',   'Разработчик'),
             ('support-l1', 'Техподдержка · 1-я линия'),
             ('support-l2', 'Техподдержка · 2-я линия'),
             ('sales-role', 'Менеджер продаж')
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
      [accountId]
    );

    await c.query('COMMIT');
    console.log('seed: done (account, admin, 4 status sets, 10 object types)');
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('seed failed:', e.message);
    process.exit(1);
  }
});
