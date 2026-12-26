// Идемпотентный seed синтетических демо-данных для AVATEAM.
//
// Помечает все demo-записи `records.data._demo = true`, demo-пользователей —
// префиксом логина `demo_`, demo-команды — по имени, ИИ-агента — префиксом
// «[demo] » в имени, demo-почту — доменом `@example.com` и `<demo-…>`.
// В начале (в транзакции) удаляет ТОЛЬКО прошлые demo-записи и demo-почту
// (полный сброс почты — только при явном DEMO_RESET_MAIL=1). Безопасно запускать
// многократно: реальные данные не затрагиваются, counts не растут, дублей нет.
//
// Запуск: pnpm db:demo  (или node packages/db/seed-demo.mjs)
import { withClient } from './lib.mjs';
import { hashPassword } from './password.mjs';

// ---------- настройки объёма ----------
const COUNTS = {
  contacts: 18,
  deals: 30,
  tasks: 45,
  contracts: 12,
  projects: 6
};
const DAYS_BACK = 90; // хронология последних ~90 дней
const DEMO_AGENT_PREFIX = '[demo] ';
const DEMO_EMAIL_DOMAIN = 'example.com';

// ---------- детерминированный-ish рандом-хелперы ----------
const rnd = () => Math.random();
const randInt = (min, max) => Math.floor(min + rnd() * (max - min + 1));
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const chance = (p) => rnd() < p;
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// случайная дата в пределах последних N дней (для created_at — прошлое)
const daysAgo = (maxDays) => {
  const d = new Date();
  d.setDate(d.getDate() - randInt(0, maxDays));
  d.setHours(randInt(8, 20), randInt(0, 59), randInt(0, 59), 0);
  return d;
};
// дата со смещением в днях от сегодня (отрицательное — прошлое, положительное — будущее)
const dayOffset = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  d.setHours(randInt(8, 20), randInt(0, 59), 0, 0);
  return d;
};
const toDate = (d) => d.toISOString().slice(0, 10); // YYYY-MM-DD

// ---------- словари русских реалистичных данных ----------
const FIRST_NAMES_M = ['Алексей', 'Дмитрий', 'Сергей', 'Иван', 'Михаил', 'Андрей', 'Павел', 'Николай'];
const FIRST_NAMES_F = ['Анна', 'Мария', 'Елена', 'Ольга', 'Татьяна', 'Наталья', 'Ирина', 'Екатерина'];
const LAST_NAMES_M = ['Смирнов', 'Иванов', 'Кузнецов', 'Попов', 'Соколов', 'Лебедев', 'Новиков', 'Морозов', 'Волков', 'Козлов'];
const LAST_NAMES_F = ['Смирнова', 'Иванова', 'Кузнецова', 'Попова', 'Соколова', 'Лебедева', 'Новикова', 'Морозова', 'Волкова', 'Козлова'];

const COMPANY_PREFIX = ['ООО', 'ИП', 'АО', 'ПАО'];
const COMPANY_WORDS = [
  'ТехноСтрой', 'Альфа Групп', 'СтройМонтаж', 'ПромТорг', 'Логистик Плюс', 'ДатаСервис',
  'Меркурий', 'Восток', 'Сибирь Трейд', 'ГеоСистемы', 'Эталон', 'Премьер', 'Гарант',
  'Импульс', 'Вектор', 'Орион', 'Каскад', 'Ремпром', 'АгроХолдинг', 'МедТехника'
];
const CONTACT_GROUPS = ['Клиент', 'Партнёр', 'Поставщик', 'Лид'];
const DEAL_SOURCES = ['Сайт', 'Реклама', 'Звонок', 'Рекомендация'];
const CHANNELS = ['telegram', 'whatsapp', 'max', 'email'];
const TASK_TAGS = ['дом', 'работа', 'срочно', 'клиент', 'договор'];

// демо-сотрудники (login -> demo_<translit>)
const DEMO_USERS = [
  { login: 'demo_petrov', name: 'Пётр', surname: 'Петров', role: 'member' },
  { login: 'demo_sidorova', name: 'Светлана', surname: 'Сидорова', role: 'member' },
  { login: 'demo_volkov', name: 'Андрей', surname: 'Волков', role: 'member' },
  { login: 'demo_orlova', name: 'Ольга', surname: 'Орлова', role: 'member' },
  { login: 'demo_belov', name: 'Борис', surname: 'Белов', role: 'admin' },
  { login: 'demo_zaytseva', name: 'Зоя', surname: 'Зайцева', role: 'member' }
];

const DEMO_TEAMS = ['Отдел продаж', 'Поддержка', 'Разработка'];

const COMMENT_TEXTS = [
  'Связался с клиентом, ждём ответа до конца недели.',
  'Подготовил коммерческое предложение, отправил на согласование.',
  'Перенесли встречу на следующий вторник.',
  'Клиент уточняет бюджет, вернётся с решением.',
  'Договор на подписи у юристов.',
  'Закрыли вопрос по доставке, всё в порядке.',
  'Нужно согласовать сроки с производством.',
  'Отправил счёт, ждём оплату.',
  'Провели демонстрацию, отзывы положительные.',
  'Добавил задачу в план на спринт.',
  'Уточнил требования, обновил ТЗ.',
  'Получили обратную связь, вносим правки.'
];
const MESSAGE_TEXTS_IN = [
  'Здравствуйте! Подскажите статус по нашему заказу?',
  'Добрый день, когда сможете прислать счёт?',
  'Спасибо за коммерческое, изучаем.',
  'Нужна дополнительная консультация по тарифам.',
  'Можно перенести звонок на завтра?'
];
const MESSAGE_TEXTS_OUT = [
  'Добрый день! Заказ в работе, отгрузка в пятницу.',
  'Счёт отправил вам на почту, проверьте, пожалуйста.',
  'Готов ответить на любые вопросы по предложению.',
  'Конечно, давайте созвонимся завтра в 11:00.',
  'Спасибо за обращение! Передал запрос менеджеру.'
];
const TIME_NOTES = [
  'Проработка задачи', 'Созвон с клиентом', 'Подготовка документов',
  'Согласование', 'Тестирование', 'Анализ требований', 'Внесение правок'
];
const CHECKLIST_ITEMS = [
  'Согласовать ТЗ', 'Подготовить смету', 'Отправить КП', 'Получить оплату',
  'Подписать договор', 'Назначить встречу', 'Проверить документы', 'Закрыть задачу'
];
// входящие письма на виртуальный ящик записи (попадают в её ленту, direction='in')
const RECORD_INBOX_MAILS = [
  { s: 'По оплате счёта', b: 'Здравствуйте! Подскажите, пожалуйста, реквизиты для оплаты — бухгалтерия готова провести платёж на этой неделе.' },
  { s: 'Уточнение по договору', b: 'Добрый день! По договору есть вопрос: уточните, пожалуйста, порядок и сроки оплаты, а также условия пролонгации.' },
  { s: 'Запрос коммерческого предложения', b: 'Здравствуйте! Просим направить актуальное коммерческое предложение с ценами и сроками поставки.' },
  { s: 'Согласование сроков', b: 'Добрый день! Нужно согласовать сроки выполнения работ. Когда сможете подключиться к короткому созвону?' },
  { s: 'Подтверждение оплаты', b: 'Здравствуйте! Оплата по счёту прошла сегодня утром. Просим выслать закрывающие документы на нашу почту.' },
  { s: 'Вопрос по КП', b: 'Добрый день! Изучили ваше предложение, осталась пара уточнений по составу работ и гарантиям. Можно обсудить?' },
  { s: 'Реквизиты для договора', b: 'Здравствуйте! Направляем реквизиты для оформления договора. При необходимости пришлём дополнительные документы.' },
  { s: 'Перенос оплаты', b: 'Добрый день! К сожалению, оплату придётся перенести на начало следующей недели. Приносим извинения за задержку.' }
];

await withClient(async (c) => {
  await c.query('BEGIN');
  try {
    // ---- аккаунт = первый существующий ----
    const acc = await c.query('SELECT id FROM accounts ORDER BY id LIMIT 1');
    if (!acc.rowCount) {
      console.log('seed-demo: аккаунтов нет -> сначала запустите db:seed. Пропуск.');
      await c.query('COMMIT');
      return;
    }
    const accountId = acc.rows[0].id;

    // =========================================================
    // 1) ОЧИСТКА ПРОШЛЫХ DEMO (идемпотентность)
    // =========================================================
    // records: каскад снимет record_actions / record_assignees / time_entries / notifications.
    // FK records_counterparty_id_fkey — NO ACTION (не каскад): сторонние (не demo)
    // записи, ссылающиеся на demo-контакт как на контрагента, заблокировали бы DELETE.
    // Сначала отвязываем такие ссылки (counterparty_id → NULL), затем удаляем demo.
    await c.query(
      `UPDATE records SET counterparty_id = NULL
        WHERE counterparty_id IN (
          SELECT id FROM records WHERE account_id = $1 AND data->>'_demo' = 'true'
        )
        AND (data->>'_demo') IS DISTINCT FROM 'true'`,
      [accountId]
    );
    const delRecords = await c.query(
      `DELETE FROM records WHERE account_id = $1 AND data->>'_demo' = 'true'`,
      [accountId]
    );
    // demo-агенты по префиксу имени (ai_sources уходят каскадом по agent_id).
    await c.query(
      `DELETE FROM ai_agents WHERE account_id = $1 AND name LIKE $2`,
      [accountId, DEMO_AGENT_PREFIX + '%']
    );
    // «висящие» demo-уведомления, не привязанные к удалённым записям.
    await c.query(
      `DELETE FROM notifications WHERE account_id = $1 AND type = 'demo'`,
      [accountId]
    );

    // =========================================================
    // 2) СПРАВОЧНИКИ ТИПОВ И СТАТУСОВ
    // =========================================================
    const otRows = await c.query(
      'SELECT id, key, status_set_id FROM object_types WHERE account_id = $1',
      [accountId]
    );
    const ot = {}; // key -> { id, status_set_id }
    for (const r of otRows.rows) ot[r.key] = { id: r.id, statusSetId: r.status_set_id };

    // статусы по status_set_id -> { key -> id, list:[{id,key,active,is_initial}] }
    const stRows = await c.query(
      `SELECT s.id, s.status_set_id, s.key, s.active, s.is_initial
         FROM statuses s
         JOIN status_sets ss ON ss.id = s.status_set_id
        WHERE ss.account_id = $1
        ORDER BY s.status_set_id, s.position`,
      [accountId]
    );
    const statusBySet = {}; // setId -> { byKey:{}, list:[] }
    for (const r of stRows.rows) {
      const bag = (statusBySet[r.status_set_id] ||= { byKey: {}, list: [] });
      bag.byKey[r.key] = r.id;
      bag.list.push(r);
    }
    const initialStatusId = (setId) => {
      const bag = statusBySet[setId];
      if (!bag) return null;
      const init = bag.list.find((s) => s.is_initial);
      return init ? init.id : (bag.list[0] ? bag.list[0].id : null);
    };

    // =========================================================
    // 3) DEMO-ПОЛЬЗОВАТЕЛИ (upsert по login)
    // =========================================================
    const passwordHash = await hashPassword('demo123');
    const demoUserIds = [];
    for (const u of DEMO_USERS) {
      const res = await c.query(
        `INSERT INTO users (account_id, login, email, name, surname, password_hash, role, type, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'user','active')
         ON CONFLICT (account_id, login) DO UPDATE
           SET name = EXCLUDED.name,
               surname = EXCLUDED.surname,
               email = EXCLUDED.email,
               role = EXCLUDED.role,
               password_hash = EXCLUDED.password_hash,
               status = 'active'
         RETURNING id`,
        [accountId, u.login, `${u.login}@${DEMO_EMAIL_DOMAIN}`, u.name, u.surname, passwordHash, u.role]
      );
      demoUserIds.push(res.rows[0].id);
    }
    // admin аккаунта — включаем в пул исполнителей/авторов
    const adminRow = await c.query(
      `SELECT id FROM users WHERE account_id = $1 AND role IN ('owner','admin') AND type='user'
       ORDER BY id LIMIT 1`,
      [accountId]
    );
    const adminId = adminRow.rowCount ? adminRow.rows[0].id : demoUserIds[0];
    const actorPool = [...demoUserIds, adminId]; // авторы/исполнители/комментаторы

    // =========================================================
    // 4) КОМАНДЫ (upsert по имени) + распределение участников
    // =========================================================
    const teamIds = {};
    for (const name of DEMO_TEAMS) {
      const res = await c.query(
        `INSERT INTO teams (account_id, name, is_default)
         VALUES ($1,$2,FALSE)
         ON CONFLICT (account_id, name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [accountId, name]
      );
      teamIds[name] = res.rows[0].id;
    }
    const teamIdList = Object.values(teamIds);
    // распределяем demo-сотрудников по командам (каждый в 1-2 команды), admin — во все
    for (let i = 0; i < demoUserIds.length; i++) {
      const uid = demoUserIds[i];
      const primary = teamIdList[i % teamIdList.length];
      const teamsForUser = new Set([primary]);
      if (chance(0.4)) teamsForUser.add(pick(teamIdList));
      for (const tid of teamsForUser) {
        await c.query(
          `INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [tid, uid]
        );
      }
    }
    for (const tid of teamIdList) {
      await c.query(
        `INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [tid, adminId]
      );
    }
    const randomTeamId = () => pick(teamIdList);

    // =========================================================
    // ОБЩИЙ ХЕЛПЕР: вставка записи + лента/время
    // =========================================================
    const insertRecord = async ({
      objectKey, title, statusId = null, data = {},
      counterpartyId = null, projectId = null, parentId = null,
      authorId = null, teamId = null, startAt = null, dueAt = null, createdAt = null
    }) => {
      const fullData = { ...data, _demo: true };
      const created = createdAt || daysAgo(DAYS_BACK);
      const res = await c.query(
        `INSERT INTO records
           (account_id, object_type_id, title, status_id, project_id, counterparty_id,
            parent_id, author_id, team_id, data, start_at, due_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$13)
         RETURNING id`,
        [
          accountId, ot[objectKey].id, title, statusId, projectId, counterpartyId,
          parentId, authorId, teamId, JSON.stringify(fullData),
          startAt, dueAt, created.toISOString()
        ]
      );
      return { id: res.rows[0].id, createdAt: created };
    };

    const addAssignee = async (recordId, userId, role = 'assignee') => {
      await c.query(
        `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,$3)
         ON CONFLICT DO NOTHING`,
        [recordId, userId, role]
      );
    };

    const addAction = async ({ recordId, authorId, type, direction = null, channel = null, text = null, payload = {}, createdAt }) => {
      await c.query(
        `INSERT INTO record_actions
           (record_id, author_id, type, direction, channel, text, payload, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
        [recordId, authorId, type, direction, channel, text, JSON.stringify(payload),
         (createdAt || daysAgo(DAYS_BACK)).toISOString()]
      );
    };

    const addTime = async (recordId, userId, createdAt) => {
      await c.query(
        `INSERT INTO time_entries (account_id, record_id, user_id, minutes, note, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [accountId, recordId, userId, randInt(15, 180), pick(TIME_NOTES),
         (createdAt || daysAgo(DAYS_BACK)).toISOString()]
      );
    };

    // лента комментариев + смена статуса на части записей
    const decorateFeed = async (rec, statusKey) => {
      // 40% записей получают 1-3 комментария
      if (chance(0.4)) {
        const n = randInt(1, 3);
        for (let i = 0; i < n; i++) {
          const author = pick(actorPool);
          const payload = { by: 'user' };
          if (chance(0.3)) payload.reactions = { '👍': [pick(actorPool)] };
          await addAction({
            recordId: rec.id, authorId: author, type: 'comment',
            text: pick(COMMENT_TEXTS), payload,
            createdAt: new Date(rec.createdAt.getTime() + randInt(1, 72) * 3600 * 1000)
          });
        }
      }
      // ~30% — событие смены статуса
      if (statusKey && chance(0.3)) {
        await addAction({
          recordId: rec.id, authorId: pick(actorPool), type: 'status_change',
          text: null, payload: { to: statusKey, by: 'user' },
          createdAt: new Date(rec.createdAt.getTime() + randInt(1, 100) * 3600 * 1000)
        });
      }
    };

    // =========================================================
    // 5) КОНТРАГЕНТЫ (компании/ИП) И КОНТАКТЫ (люди)
    // =========================================================
    const counterpartyIds = [];
    const contactIds = [];
    const companyCount = Math.ceil(COUNTS.contacts * 0.55);
    const hasCounterpartyType = Boolean(ot.counterparty);

    for (let i = 0; i < COUNTS.contacts; i++) {
      const isCompany = i < companyCount;
      const phone = `+7 9${randInt(10, 99)} ${randInt(100, 999)}-${randInt(10, 99)}-${randInt(10, 99)}`;
      const slug = isCompany ? `company${i + 1}` : `contact${i - companyCount + 1}`;
      const created = daysAgo(DAYS_BACK);

      if (isCompany) {
        const prefix = pick(COMPANY_PREFIX);
        const kind = prefix === 'ИП' ? 'ИП' : 'Компания';
        const title = `${prefix} «${pick(COMPANY_WORDS)}»`;
        const rec = await insertRecord({
          objectKey: hasCounterpartyType ? 'counterparty' : 'contact',
          title,
          statusId: null,
          data: {
            phone,
            email: `${slug}@${DEMO_EMAIL_DOMAIN}`,
            kind,
            group: pick(CONTACT_GROUPS)
          },
          teamId: randomTeamId(),
          authorId: pick(actorPool),
          createdAt: created
        });
        counterpartyIds.push(rec.id);
        await decorateFeed(rec, null);
      } else {
        const male = chance(0.5);
        const fn = male ? pick(FIRST_NAMES_M) : pick(FIRST_NAMES_F);
        const ln = male ? pick(LAST_NAMES_M) : pick(LAST_NAMES_F);
        const title = `${fn} ${ln}`;
        const rec = await insertRecord({
          objectKey: 'contact',
          title,
          statusId: null, // у контактов нет набора статусов
          counterpartyId: counterpartyIds.length && chance(0.6) ? pick(counterpartyIds) : null,
          data: {
            phone,
            email: `${slug}@${DEMO_EMAIL_DOMAIN}`,
            telegram: `@${slug}`,
            group: pick(CONTACT_GROUPS)
          },
          teamId: randomTeamId(),
          authorId: pick(actorPool),
          createdAt: created
        });
        contactIds.push(rec.id);
        await decorateFeed(rec, null);
      }
    }

    const allPartyIds = [...counterpartyIds, ...contactIds];
    const counterpartyPool = counterpartyIds.length ? counterpartyIds : contactIds;

    // =========================================================
    // 9) ОМНИКАНАЛЬНЫЕ СООБЩЕНИЯ на ~10 контактах/контрагентах
    // =========================================================
    const omniContacts = shuffle(allPartyIds).slice(0, Math.min(10, allPartyIds.length));
    for (const cid of omniContacts) {
      const n = randInt(2, 5);
      const channel = pick(CHANNELS);
      for (let i = 0; i < n; i++) {
        const direction = chance(0.5) ? 'in' : 'out';
        await addAction({
          recordId: cid,
          authorId: direction === 'out' ? pick(actorPool) : null,
          type: 'message',
          direction,
          channel,
          text: direction === 'in' ? pick(MESSAGE_TEXTS_IN) : pick(MESSAGE_TEXTS_OUT),
          payload: { by: direction === 'out' ? 'user' : 'contact' },
          createdAt: daysAgo(30)
        });
      }
    }

    // =========================================================
    // 7) ПРОЕКТЫ
    // =========================================================
    const projectIds = [];
    const PROJECT_NAMES = [
      'Внедрение CRM', 'Миграция на AVATEAM', 'Запуск маркетплейса', 'Редизайн сайта',
      'Автоматизация склада', 'Интеграция с 1С', 'Мобильное приложение', 'Аналитический портал'
    ];
    for (let i = 0; i < COUNTS.projects; i++) {
      const start = dayOffset(-randInt(20, 80));
      const end = dayOffset(randInt(10, 90));
      const responsible = pick(actorPool);
      const rec = await insertRecord({
        objectKey: 'project',
        title: PROJECT_NAMES[i % PROJECT_NAMES.length],
        statusId: null,
        data: {
          start: toDate(start),
          end: toDate(end),
          progress: randInt(0, 100)
        },
        teamId: randomTeamId(),
        authorId: responsible,
        startAt: start.toISOString(),
        dueAt: end.toISOString(),
        createdAt: daysAgo(DAYS_BACK)
      });
      projectIds.push(rec.id);
      await addAssignee(rec.id, responsible, 'assignee');
      await decorateFeed(rec, null);
    }

    // =========================================================
    // 4) СДЕЛКИ
    // =========================================================
    // реалистичное распределение по воронке: больше в середине
    const DEAL_STAGE_WEIGHTS = [
      ['new', 4], ['processing', 8], ['offer', 7], ['demo', 5], ['won', 3], ['lost', 3]
    ];
    const dealStagePool = DEAL_STAGE_WEIGHTS.flatMap(([k, w]) => Array(w).fill(k));
    const dealSetId = ot.deal.statusSetId;
    let dealCount = 0;
    const dealRecs = []; // {id, counterpartyId} — для виртуальных входящих писем
    for (let i = 0; i < COUNTS.deals; i++) {
      const stage = pick(dealStagePool);
      const statusId = statusBySet[dealSetId].byKey[stage] ?? initialStatusId(dealSetId);
      const counterpartyId = pick(counterpartyPool);
      const assignee = pick(actorPool);
      const created = daysAgo(DAYS_BACK);
      const amount = randInt(50, 3000) * 1000; // 50k–3M
      // ожидаемая дата закрытия = срок сделки (due_at): закрытые (won/lost) — в прошлом,
      // активные — от −20 до +60 дней, чтобы воронка наполняла календарь текущего месяца
      const closeAt = ['won', 'lost'].includes(stage)
        ? dayOffset(-randInt(1, 30))
        : dayOffset(randInt(-20, 60));
      const rec = await insertRecord({
        objectKey: 'deal',
        title: `Сделка №${1000 + i} — ${pick(COMPANY_WORDS)}`,
        statusId,
        data: {
          amount,
          probability: ['won'].includes(stage) ? 100 : (['lost'].includes(stage) ? 0 : randInt(10, 90)),
          source: pick(DEAL_SOURCES),
          expected_close: toDate(closeAt)
        },
        counterpartyId,
        teamId: teamIds['Отдел продаж'],
        authorId: assignee,
        startAt: created.toISOString(),
        dueAt: closeAt.toISOString(),
        createdAt: created
      });
      await addAssignee(rec.id, assignee, 'assignee');
      await decorateFeed(rec, stage);
      dealRecs.push({ id: rec.id, counterpartyId });
      dealCount++;
    }

    // =========================================================
    // 6) ДОГОВОРЫ
    // =========================================================
    const contractSetId = ot.contract.statusSetId;
    const contractStages = statusBySet[contractSetId].list.map((s) => s.key);
    for (let i = 0; i < COUNTS.contracts; i++) {
      const stage = pick(contractStages);
      const statusId = statusBySet[contractSetId].byKey[stage] ?? initialStatusId(contractSetId);
      const start = dayOffset(-randInt(10, 120));
      const end = dayOffset(randInt(30, 365));
      const amount = randInt(100, 5000) * 1000;
      const counterpartyId = pick(counterpartyPool);
      const responsible = pick(actorPool);
      const rec = await insertRecord({
        objectKey: 'contract',
        title: `Договор Д-2026-${String(100 + i).padStart(3, '0')}`,
        statusId,
        data: {
          number: `Д-2026-${String(100 + i).padStart(3, '0')}`,
          amount,
          monthly_amount: Math.round(amount / randInt(6, 24)),
          start: toDate(start),
          end: toDate(end),
          original_present: chance(0.6)
        },
        counterpartyId,
        teamId: randomTeamId(),
        authorId: responsible,
        startAt: start.toISOString(),
        dueAt: end.toISOString(),
        createdAt: daysAgo(DAYS_BACK)
      });
      await addAssignee(rec.id, responsible, 'assignee');
      await decorateFeed(rec, stage);
    }

    // =========================================================
    // 5) ЗАДАЧИ
    // =========================================================
    const taskSetId = ot.task.statusSetId;
    const taskStages = statusBySet[taskSetId].list; // {id,key,active,is_initial}
    // распределение: больше активных, часть завершённых/отменённых
    const TASK_STAGE_WEIGHTS = [
      ['new', 5], ['in_progress', 6], ['review', 4], ['done', 4], ['cancelled', 1]
    ];
    const taskStagePool = TASK_STAGE_WEIGHTS.flatMap(([k, w]) => Array(w).fill(k));
    const TASK_TITLES = [
      'Подготовить КП', 'Созвон с клиентом', 'Согласовать договор', 'Выставить счёт',
      'Подготовить отчёт', 'Обновить ТЗ', 'Проверить документы', 'Назначить встречу',
      'Закрыть задачу по поддержке', 'Внести правки в смету', 'Демонстрация продукта',
      'Анализ требований', 'Тестирование функции', 'Подготовить презентацию'
    ];
    // варианты срока (due_at)
    const DUE_VARIANTS = [
      () => dayOffset(-randInt(1, 20)),   // просроченные
      () => dayOffset(0),                  // сегодня
      () => dayOffset(randInt(1, 7)),      // неделя
      () => dayOffset(randInt(8, 60)),     // будущее
      () => null                            // без срока
    ];
    const tasksForTime = []; // часть задач для учёта времени
    const taskRecs = []; // {id, counterpartyId} — для виртуальных входящих писем
    for (let i = 0; i < COUNTS.tasks; i++) {
      const stage = pick(taskStagePool);
      const statusId = statusBySet[taskSetId].byKey[stage];
      const dueFn = pick(DUE_VARIANTS);
      const due = dueFn();
      const assignee = pick(actorPool);
      const created = daysAgo(DAYS_BACK);

      const data = {};
      if (chance(0.6)) data.priority = pick([1, 2, 3]);
      if (chance(0.5)) {
        const tagCount = randInt(1, 3);
        data.tags = shuffle(TASK_TAGS).slice(0, tagCount);
      }
      if (chance(0.35)) {
        const n = randInt(2, 4);
        data.checklist = shuffle(CHECKLIST_ITEMS).slice(0, n).map((text) => ({ text, done: chance(0.5) }));
      }

      const linkToProject = chance(0.35) && projectIds.length ? pick(projectIds) : null;
      const linkToContact = chance(0.4) && counterpartyPool.length ? pick(counterpartyPool) : null;

      const rec = await insertRecord({
        objectKey: 'task',
        title: pick(TASK_TITLES),
        statusId,
        data,
        projectId: linkToProject,
        counterpartyId: linkToContact,
        teamId: randomTeamId(),
        authorId: assignee,
        dueAt: due ? due.toISOString() : null,
        createdAt: created
      });
      await addAssignee(rec.id, assignee, 'assignee');
      await decorateFeed(rec, stage);
      tasksForTime.push({ id: rec.id, assignee, createdAt: created });
      taskRecs.push({ id: rec.id, counterpartyId: linkToContact });
    }

    // =========================================================
    // 9b) ВИРТУАЛЬНЫЕ ЯЩИКИ ЗАПИСЕЙ: входящие письма в ленты сделок/задач
    // =========================================================
    // У каждой записи есть e-mail вида {typeKey}-{id}@inbox.example.com; письма на
    // него «прилетают» в её ленту (record_actions, type='email', direction='in').
    // Берём ~12–15 случайных записей (микс сделок и задач) и добавляем 1–2 письма.
    const INBOX_DOMAIN = process.env.INBOX_DOMAIN || `inbox.${DEMO_EMAIL_DOMAIN}`;
    // карта контакт/контрагент -> {title, email} (для from письма, если у записи есть контрагент)
    const contactInfo = {};
    if (allPartyIds.length) {
      const crows = (await c.query(
        `SELECT id, title, data->>'email' AS email FROM records WHERE id = ANY($1::bigint[])`,
        [allPartyIds]
      )).rows;
      for (const r of crows) contactInfo[r.id] = { title: r.title, email: r.email };
    }
    // внешний адрес-фолбэк, если у записи нет контрагента или у него нет email
    const externalFrom = () => {
      const fn = chance(0.5) ? pick(FIRST_NAMES_M) : pick(FIRST_NAMES_F);
      const ln = chance(0.5) ? pick(LAST_NAMES_M) : pick(LAST_NAMES_F);
      const slug = `client${randInt(100, 999)}`;
      return { name: `${fn} ${ln}`, email: `${slug}@${DEMO_EMAIL_DOMAIN}` };
    };

    const inboxPool = shuffle([
      ...dealRecs.map((r) => ({ ...r, typeKey: 'deal' })),
      ...taskRecs.map((r) => ({ ...r, typeKey: 'task' }))
    ]).slice(0, randInt(12, 15));

    let recordInboxMails = 0;
    for (const r of inboxPool) {
      const n = randInt(1, 2);
      for (let i = 0; i < n; i++) {
        const tpl = pick(RECORD_INBOX_MAILS);
        const ci = r.counterpartyId ? contactInfo[r.counterpartyId] : null;
        const from = ci && ci.email
          ? { name: ci.title, email: ci.email }
          : externalFrom();
        await addAction({
          recordId: r.id,
          authorId: null, // системное входящее
          type: 'email',
          direction: 'in',
          channel: 'email',
          text: tpl.b,
          payload: { subject: tpl.s, from, to: `${r.typeKey}-${r.id}@${INBOX_DOMAIN}` },
          createdAt: daysAgo(30)
        });
        recordInboxMails++;
      }
    }

    // =========================================================
    // 10) УЧЁТ ВРЕМЕНИ на ~20 задачах
    // =========================================================
    const timeTasks = shuffle(tasksForTime).slice(0, Math.min(20, tasksForTime.length));
    for (const t of timeTasks) {
      const n = randInt(1, 3);
      for (let i = 0; i < n; i++) {
        await addTime(t.id, t.assignee, new Date(t.createdAt.getTime() + randInt(1, 100) * 3600 * 1000));
      }
    }

    // =========================================================
    // 11) ИИ-АГЕНТ + ИСТОЧНИКИ ЗНАНИЙ
    // =========================================================
    const agentRes = await c.query(
      `INSERT INTO ai_agents (account_id, name, system_prompt, model, temperature)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [
        accountId,
        `${DEMO_AGENT_PREFIX}Менеджер продаж`,
        'Ты — вежливый менеджер продаж AVATEAM. Помогаешь квалифицировать лиды, ' +
          'отвечаешь на вопросы о продукте и тарифах, опираясь на базу знаний.',
        'gpt-4o-mini',
        0.4
      ]
    );
    const agentId = agentRes.rows[0].id;
    const AI_SOURCES = [
      {
        title: 'Тарифы AVATEAM',
        content: 'AVATEAM предлагает три тарифа: Старт (бесплатно до 5 пользователей), ' +
          'Бизнес (590 ₽/польз./мес) и Корпоративный (по запросу, с SLA и приоритетной поддержкой).'
      },
      {
        title: 'Скрипт квалификации лида',
        content: 'Уточни: размер компании, текущую CRM, основную боль, бюджет и сроки внедрения. ' +
          'Если бюджет не определён — предложи демонстрацию платформы.'
      }
    ];
    for (const s of AI_SOURCES) {
      await c.query(
        `INSERT INTO ai_sources (account_id, agent_id, title, content) VALUES ($1,$2,$3,$4)`,
        [accountId, agentId, s.title, s.content]
      );
    }

    // =========================================================
    // 8b) ПАРА DEMO-УВЕДОМЛЕНИЙ ДЛЯ ADMIN (type='demo' — чистятся в начале)
    // =========================================================
    for (let i = 0; i < 2; i++) {
      await c.query(
        `INSERT INTO notifications (account_id, user_id, type, text, created_at)
         VALUES ($1,$2,'demo',$3,$4)`,
        [accountId, adminId, pick([
          'Вам назначена новая сделка',
          'Новый комментарий по задаче'
        ]), daysAgo(7).toISOString()]
      );
    }

    // =========================================================
    // 8c) DEMO-УВЕДОМЛЕНИЯ О НОВЫХ ПИСЬМАХ (type='email')
    // Привязаны к demo-записям (record_id) — чистятся каскадом при пересеве.
    // recordTitle в колокольчике подтянется JOIN'ом по records.
    // Время разнесено по «Сегодня»/«Вчера»/«Ранее» — чтобы группировка была видна.
    // =========================================================
    const EMAIL_SUBJECTS = [
      'Запрос коммерческого предложения',
      'Статус по нашему заказу',
      'Счёт на оплату',
      'Договор на согласовании',
      'Вопрос по технической поддержке'
    ];
    const emailNotifTargets = [...dealRecs, ...taskRecs].filter((r) => r && r.id);
    // когда: 0 ч (сегодня), ~26 ч (вчера), ~4 дн (ранее) и т.д.
    const hoursAgoList = [1, 5, 26, 30, 96, 120];
    const emailNotifCount = Math.min(6, emailNotifTargets.length);
    for (let i = 0; i < emailNotifCount; i++) {
      const target = emailNotifTargets[i % emailNotifTargets.length];
      const subject = EMAIL_SUBJECTS[i % EMAIL_SUBJECTS.length];
      const hoursAgo = hoursAgoList[i % hoursAgoList.length];
      const when = new Date(Date.now() - hoursAgo * 3600 * 1000).toISOString();
      await c.query(
        `INSERT INTO notifications (account_id, user_id, type, text, record_id, created_at)
         VALUES ($1,$2,'email',$3,$4,$5)`,
        [accountId, adminId, `Новое письмо: ${subject}`, target.id, when]
      );
    }

    // =========================================================
    // 12) ПОЧТА (модуль «Почта»): ящики демо-юзеров + письма основного ящика
    // =========================================================
    const DEMO_LABELS = [
      { name: 'Важное', color: '#cc0000' },   // красный
      { name: 'Клиенты', color: '#6aa84f' },  // зелёный
      { name: 'Позже', color: '#f1c232' }     // жёлтый
    ];
    // Безопасная очистка: по умолчанию удаляем ТОЛЬКО демо-почту (<demo-…>,
    // ящики @example.com и demo_* пользователей), не трогая реальные ящики и письма.
    // Полный сброс почты аккаунта выполняется только при явном DEMO_RESET_MAIL=1.
    if (process.env.DEMO_RESET_MAIL === '1') {
      await c.query(
        `DELETE FROM email_message_labels
          WHERE message_id IN (SELECT id FROM email_messages WHERE account_id = $1)`,
        [accountId]
      );
      await c.query('DELETE FROM email_labels WHERE account_id = $1', [accountId]);
      await c.query('DELETE FROM email_messages WHERE account_id = $1', [accountId]);
      await c.query('DELETE FROM email_mailboxes WHERE account_id = $1', [accountId]);
    } else {
      await c.query(
        `DELETE FROM email_messages
          WHERE account_id = $1
            AND (
              message_id LIKE '<demo-%'
              OR mailbox_id IN (
                SELECT id FROM email_mailboxes
                 WHERE account_id = $1
                   AND (
                     lower(email_address) LIKE $2
                     OR user_id IN (SELECT id FROM users WHERE account_id = $1 AND login LIKE 'demo\\_%')
                   )
              )
            )`,
        [accountId, `%@${DEMO_EMAIL_DOMAIN}`]
      );
      await c.query(
        `DELETE FROM email_labels
          WHERE account_id = $1
            AND name = ANY($2::text[])
            AND NOT EXISTS (
              SELECT 1 FROM email_message_labels ml WHERE ml.label_id = email_labels.id
            )`,
        [accountId, DEMO_LABELS.map((l) => l.name)]
      );
      await c.query(
        `DELETE FROM email_mailboxes
          WHERE account_id = $1
            AND (
              lower(email_address) LIKE $2
              OR user_id IN (SELECT id FROM users WHERE account_id = $1 AND login LIKE 'demo\\_%')
            )`,
        [accountId, `%@${DEMO_EMAIL_DOMAIN}`]
      );
    }

    // транслит логина demo_<x> -> латиница для адреса (берём часть после demo_)
    const mailLocalPart = (login, userId) => {
      const base = (login || `user${userId}`).replace(/^demo_/, '');
      return /^[a-z0-9._-]+$/i.test(base) && base.length ? base : `user${userId}`;
    };

    // имена/логины всех демо-юзеров + admin (для display_name ящика)
    const mailUserRows = await c.query(
      `SELECT id, login, (name || ' ' || surname) AS name FROM users
        WHERE account_id = $1 AND id = ANY($2::bigint[])`,
      [accountId, actorPool]
    );
    const mailboxByUser = {}; // userId -> { id, email, name }
    for (const u of mailUserRows.rows) {
      // Если у реального пользователя (например admin) уже есть боевой ящик, переиспользуем его.
      const existingBox = await c.query(
        `SELECT id, email_address FROM email_mailboxes
          WHERE account_id = $1 AND user_id = $2
          ORDER BY id LIMIT 1`,
        [accountId, u.id]
      );
      if (existingBox.rowCount) {
        mailboxByUser[u.id] = {
          id: existingBox.rows[0].id,
          email: existingBox.rows[0].email_address,
          name: u.name
        };
        continue;
      }
      const email = `${mailLocalPart(u.login, u.id)}@${DEMO_EMAIL_DOMAIN}`;
      const res = await c.query(
        `INSERT INTO email_mailboxes (account_id, user_id, email_address, display_name)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (account_id, email_address) DO UPDATE
           SET display_name = EXCLUDED.display_name
         RETURNING id`,
        [accountId, u.id, email, u.name]
      );
      mailboxByUser[u.id] = { id: res.rows[0].id, email, name: u.name };
    }

    // основной ящик: admin (или первый actor) — туда генерим ~50 писем
    const mainUserId = mailboxByUser[adminId] ? adminId : actorPool[0];
    const mainBox = mailboxByUser[mainUserId];

    // контакты/контрагенты с email/title (для входящих писем и привязки contact_id)
    const mailContacts = (await c.query(
      `SELECT id, title, data->>'email' AS email FROM records
        WHERE id = ANY($1::bigint[])`,
      [allPartyIds]
    )).rows.map((r, i) => ({
      id: r.id,
      title: r.title || `Контакт ${i + 1}`,
      email: r.email || `contact${i + 1}@${DEMO_EMAIL_DOMAIN}`
    }));

    // шаблоны писем (реалистичные русские темы/тела про сделки/счета/договоры/поддержку)
    const MAIL_INBOX = [
      { s: 'Запрос коммерческого предложения', b: 'Здравствуйте! Просим направить коммерческое предложение по интересующим нас позициям. Заранее благодарим за оперативный ответ.' },
      { s: 'Статус по нашему заказу', b: 'Добрый день! Подскажите, пожалуйста, текущий статус по нашему заказу и ориентировочные сроки отгрузки.' },
      { s: 'Счёт на оплату', b: 'Добрый день. Получили ваш счёт, передали в бухгалтерию. Оплата пройдёт в течение трёх рабочих дней.' },
      { s: 'Договор на согласовании', b: 'Здравствуйте. Договор передан нашим юристам на согласование. По итогам вернёмся с правками или подписанным экземпляром.' },
      { s: 'Вопрос по технической поддержке', b: 'Добрый день! Возникла проблема при работе с системой: не сохраняются изменения в карточке. Просим помочь разобраться.' },
      { s: 'Уточнение по тарифам', b: 'Здравствуйте! Уточните, пожалуйста, условия по корпоративному тарифу и возможность приоритетной поддержки.' },
      { s: 'Перенос встречи', b: 'Добрый день. К сожалению, вынуждены перенести встречу. Предлагаем следующий вторник в первой половине дня. Удобно ли вам?' },
      { s: 'Благодарность за демонстрацию', b: 'Спасибо за подробную демонстрацию платформы! Обсудим внутри команды и вернёмся с решением до конца недели.' },
      { s: 'Реквизиты для договора', b: 'Здравствуйте. Направляем наши реквизиты для оформления договора. При необходимости готовы предоставить дополнительные документы.' },
      { s: 'Подтверждение оплаты', b: 'Добрый день! Подтверждаем оплату по счёту. Просим выслать закрывающие документы на нашу почту.' }
    ];
    const MAIL_SENT = [
      { s: 'Коммерческое предложение', b: 'Добрый день! Направляем коммерческое предложение во вложении. Будем рады ответить на любые вопросы.' },
      { s: 'Счёт на оплату', b: 'Здравствуйте! Счёт на оплату прикреплён к письму. Оплата в течение пяти рабочих дней. Спасибо за сотрудничество.' },
      { s: 'Договор к подписанию', b: 'Добрый день. Направляем договор к подписанию. Просим вернуть подписанный экземпляр или прислать замечания.' },
      { s: 'Ответ по технической поддержке', b: 'Здравствуйте! По вашему обращению: проблема воспроизведена и передана в разработку. Сообщим о решении дополнительно.' },
      { s: 'Приглашение на демонстрацию', b: 'Добрый день! Предлагаем провести демонстрацию платформы в удобное для вас время. Когда вам будет комфортно созвониться?' },
      { s: 'Закрывающие документы', b: 'Здравствуйте! Закрывающие документы по сделке во вложении. Подтвердите, пожалуйста, получение.' }
    ];
    const MAIL_DRAFTS = [
      { s: 'Черновик: коммерческое предложение', b: 'Добрый день! Подготовил предложение, осталось уточнить финальную цену и условия доставки...' },
      { s: 'Черновик: ответ по договору', b: 'Здравствуйте. По договору есть пара замечаний, которые нужно согласовать с юристами...' },
      { s: 'Черновик: напоминание об оплате', b: 'Добрый день! Напоминаем об оплате выставленного счёта...' }
    ];
    const ATTACH_FILES = [
      { filename: 'Коммерческое_предложение.pdf', mime: 'application/pdf', size: 184320 },
      { filename: 'Счёт_на_оплату.pdf', mime: 'application/pdf', size: 96250 },
      { filename: 'Договор.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size: 245760 },
      { filename: 'Презентация.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', size: 1048576 },
      { filename: 'Реквизиты.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 32100 }
    ];

    let mailMsgCount = 0;
    const genMessageId = () => `<demo-${Date.now()}-${randInt(100000, 999999)}@${DEMO_EMAIL_DOMAIN}>`;

    // вставка одного письма + опциональных вложений
    const insertMail = async (m) => {
      const res = await c.query(
        `INSERT INTO email_messages
           (account_id, mailbox_id, folder, direction, from_name, from_email,
            to_addrs, cc_addrs, subject, body_text, is_read, is_starred,
            thread_id, in_reply_to, message_id, contact_id, created_at, sent_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING id`,
        [
          accountId, m.mailboxId, m.folder, m.direction, m.fromName, m.fromEmail,
          JSON.stringify(m.to || []), JSON.stringify(m.cc || []),
          m.subject, m.bodyText, m.isRead ?? true, m.isStarred ?? false,
          m.threadId ?? null, m.inReplyTo ?? null, m.messageId ?? genMessageId(),
          m.contactId ?? null, m.createdAt.toISOString(),
          m.sentAt ? m.sentAt.toISOString() : null
        ]
      );
      const id = res.rows[0].id;
      for (const att of m.attachments || []) {
        await c.query(
          `INSERT INTO email_attachments (message_id, filename, mime_type, size_bytes)
           VALUES ($1,$2,$3,$4)`,
          [id, att.filename, att.mime, att.size]
        );
      }
      mailMsgCount++;
      return id;
    };

    // ~25 входящих: от контактов, часть непрочитанных/помеченных/с вложениями.
    // Собираем id входящих, чтобы потом назначить части писем демо-метки.
    const inboxMsgIds = [];
    for (let i = 0; i < 25; i++) {
      const ct = pick(mailContacts);
      const tpl = pick(MAIL_INBOX);
      const created = daysAgo(30);
      const attachments = chance(0.3)
        ? shuffle(ATTACH_FILES).slice(0, randInt(1, 2))
        : [];
      const id = await insertMail({
        mailboxId: mainBox.id, folder: 'inbox', direction: 'in',
        fromName: ct.title, fromEmail: ct.email,
        to: [{ name: mainBox.name, email: mainBox.email }],
        subject: tpl.s, bodyText: tpl.b,
        isRead: chance(0.45) ? false : true, // часть непрочитанных
        isStarred: chance(0.2),
        contactId: chance(0.6) ? ct.id : null, // часть привязана к контакту
        attachments,
        createdAt: created, sentAt: created
      });
      inboxMsgIds.push(id);
    }

    // ~15 отправленных: from = основной ящик, to = контакт/коллега
    const colleagues = actorPool.filter((id) => id !== mainUserId).map((id) => mailboxByUser[id]).filter(Boolean);
    for (let i = 0; i < 15; i++) {
      const tpl = pick(MAIL_SENT);
      const toContact = chance(0.7) || colleagues.length === 0;
      const recipient = toContact
        ? (() => { const ct = pick(mailContacts); return { name: ct.title, email: ct.email, contactId: ct.id }; })()
        : (() => { const co = pick(colleagues); return { name: co.name, email: co.email, contactId: null }; })();
      const created = daysAgo(30);
      await insertMail({
        mailboxId: mainBox.id, folder: 'sent', direction: 'out',
        fromName: mainBox.name, fromEmail: mainBox.email,
        to: [{ name: recipient.name, email: recipient.email }],
        subject: tpl.s, bodyText: tpl.b,
        isRead: true, isStarred: chance(0.1),
        contactId: recipient.contactId,
        attachments: chance(0.35) ? [pick(ATTACH_FILES)] : [],
        createdAt: created, sentAt: created
      });
    }

    // ~3 черновика
    for (let i = 0; i < 3; i++) {
      const tpl = MAIL_DRAFTS[i % MAIL_DRAFTS.length];
      const ct = pick(mailContacts);
      const created = daysAgo(10);
      await insertMail({
        mailboxId: mainBox.id, folder: 'drafts', direction: 'out',
        fromName: mainBox.name, fromEmail: mainBox.email,
        to: [{ name: ct.title, email: ct.email }],
        subject: tpl.s, bodyText: tpl.b,
        isRead: true,
        createdAt: created, sentAt: null
      });
    }

    // ~4 архив
    for (let i = 0; i < 4; i++) {
      const ct = pick(mailContacts);
      const tpl = pick(MAIL_INBOX);
      const created = daysAgo(60);
      await insertMail({
        mailboxId: mainBox.id, folder: 'archive', direction: 'in',
        fromName: ct.title, fromEmail: ct.email,
        to: [{ name: mainBox.name, email: mainBox.email }],
        subject: tpl.s, bodyText: tpl.b,
        isRead: true, isStarred: chance(0.15),
        contactId: chance(0.5) ? ct.id : null,
        createdAt: created, sentAt: created
      });
    }

    // ~2 корзина
    for (let i = 0; i < 2; i++) {
      const ct = pick(mailContacts);
      const tpl = pick(MAIL_INBOX);
      const created = daysAgo(45);
      await insertMail({
        mailboxId: mainBox.id, folder: 'trash', direction: 'in',
        fromName: ct.title, fromEmail: ct.email,
        to: [{ name: mainBox.name, email: mainBox.email }],
        subject: tpl.s, bodyText: tpl.b,
        isRead: true,
        createdAt: created, sentAt: created
      });
    }

    // пара тредов: входящее → наш ответ (in_reply_to/thread_id связаны)
    for (let i = 0; i < 2; i++) {
      const ct = pick(mailContacts);
      const tpl = pick(MAIL_INBOX);
      const threadId = genMessageId();
      const incomingCreated = daysAgo(20);
      const incomingId = await insertMail({
        mailboxId: mainBox.id, folder: 'inbox', direction: 'in',
        fromName: ct.title, fromEmail: ct.email,
        to: [{ name: mainBox.name, email: mainBox.email }],
        subject: tpl.s, bodyText: tpl.b,
        isRead: true, threadId, messageId: threadId,
        contactId: ct.id,
        createdAt: incomingCreated, sentAt: incomingCreated
      });
      const replyCreated = new Date(incomingCreated.getTime() + randInt(2, 48) * 3600 * 1000);
      await insertMail({
        mailboxId: mainBox.id, folder: 'sent', direction: 'out',
        fromName: mainBox.name, fromEmail: mainBox.email,
        to: [{ name: ct.title, email: ct.email }],
        subject: `Re: ${tpl.s}`,
        bodyText: 'Добрый день! Спасибо за обращение. По вашему вопросу подготовили развёрнутый ответ — детали ниже. С уважением, команда AVATEAM.',
        isRead: true, threadId, inReplyTo: incomingId,
        contactId: ct.id,
        createdAt: replyCreated, sentAt: replyCreated
      });
    }

    // переписки во «Входящих»: ветки из нескольких входящих писем одной темы
    // (общий thread_id, цепочка in_reply_to) — для демонстрации conversation view.
    const THREAD_TOPICS = [
      { s: 'Согласование коммерческого предложения', msgs: [
        'Здравствуйте! Получили ваше КП, изучаем. Пара уточнений по срокам поставки будет позже.',
        'Уточняем: возможна ли отгрузка партиями и какие условия по предоплате?',
        'И последнее — нужен ли отдельный договор на сервисное обслуживание?'
      ] },
      { s: 'Подключение корпоративного тарифа', msgs: [
        'Добрый день! Интересует корпоративный тариф на 50 пользователей. Пришлите условия.',
        'Спасибо за расчёт. Можно ли добавить приоритетную поддержку в пакет?'
      ] },
      { s: 'Вопрос по интеграции с 1С', msgs: [
        'Здравствуйте! Планируем интеграцию с 1С. Есть ли готовый коннектор?',
        'Понятно. Какой формат обмена поддерживается — XML или JSON?',
        'Отлично. Когда сможем назначить технический созвон с вашим интегратором?'
      ] },
    ];
    for (const topic of THREAD_TOPICS) {
      const ct = pick(mailContacts);
      const threadId = genMessageId();
      let prevId = null;
      const baseDays = randInt(3, 14);
      for (let k = 0; k < topic.msgs.length; k++) {
        const created = daysAgo(baseDays - k); // письма ветки идут по времени
        prevId = await insertMail({
          mailboxId: mainBox.id, folder: 'inbox', direction: 'in',
          fromName: ct.title, fromEmail: ct.email,
          to: [{ name: mainBox.name, email: mainBox.email }],
          subject: k === 0 ? topic.s : `Re: ${topic.s}`,
          bodyText: topic.msgs[k],
          isRead: k < topic.msgs.length - 1, // последнее письмо ветки — непрочитанное
          threadId, messageId: k === 0 ? threadId : genMessageId(),
          inReplyTo: prevId,
          contactId: ct.id,
          createdAt: created, sentAt: created
        });
      }
    }

    // 12b) ДЕМО-МЕТКИ/ЯРЛЫКИ основного ящика (как в Gmail/Outlook): создаём или
    // переиспользуем метки владельца основного ящика и назначаем части входящих писем.
    const demoLabelIds = [];
    for (const lbl of DEMO_LABELS) {
      const existing = await c.query(
        `SELECT id FROM email_labels
          WHERE account_id = $1 AND user_id = $2 AND name = $3
          ORDER BY id LIMIT 1`,
        [accountId, mainUserId, lbl.name]
      );
      if (existing.rowCount) {
        demoLabelIds.push(existing.rows[0].id);
        continue;
      }
      const res = await c.query(
        `INSERT INTO email_labels (account_id, user_id, name, color)
         VALUES ($1,$2,$3,$4) RETURNING id`,
        [accountId, mainUserId, lbl.name, lbl.color]
      );
      demoLabelIds.push(res.rows[0].id);
    }

    // Назначаем метки ~60% входящих: 1–2 случайные метки на письмо (без дублей).
    let mailLabelAssignments = 0;
    for (const msgId of inboxMsgIds) {
      if (!chance(0.6)) continue;
      const labels = shuffle(demoLabelIds).slice(0, randInt(1, 2));
      for (const labelId of labels) {
        await c.query(
          `INSERT INTO email_message_labels (message_id, label_id)
           VALUES ($1,$2) ON CONFLICT (message_id, label_id) DO NOTHING`,
          [msgId, labelId]
        );
        mailLabelAssignments++;
      }
    }

    // =========================================================
    // 13) КАЛЕНДАРЬ: внешние подключения admin + встречи (внутренние/внешние)
    // =========================================================
    // Безопасная очистка: удаляем только demo-события (`external_id LIKE 'demo-%'`)
    // и demo-подключения (`config._demo = true` или `@example.com`), не трогая живые.
    await c.query(
      `DELETE FROM calendar_events
        WHERE account_id = $1
          AND (
            external_id LIKE 'demo-%'
            OR calendar_account_id IN (
              SELECT id FROM calendar_accounts
               WHERE account_id = $1
                 AND (config->>'_demo' = 'true' OR lower(COALESCE(config->>'email', '')) LIKE $2)
            )
          )`,
      [accountId, `%@${DEMO_EMAIL_DOMAIN}`]
    );
    await c.query(
      `DELETE FROM calendar_accounts
        WHERE account_id = $1
          AND (config->>'_demo' = 'true' OR lower(COALESCE(config->>'email', '')) LIKE $2)`,
      [accountId, `%@${DEMO_EMAIL_DOMAIN}`]
    );

    // 13a) Два внешних подключения admin: Google «Личный», Yandex «Работа».
    const calAccounts = [
      {
        provider: 'google',
        name: 'Личный',
        color: '#3d85c6',
        config: { email: `${mailLocalPart('admin', adminId)}-personal@${DEMO_EMAIL_DOMAIN}`, _demo: true }
      },
      {
        provider: 'yandex',
        name: 'Работа',
        color: '#cc4125',
        config: { email: `${mailLocalPart('admin', adminId)}-work@${DEMO_EMAIL_DOMAIN}`, _demo: true }
      }
    ];
    const calAccountIds = [];
    for (const a of calAccounts) {
      const res = await c.query(
        `INSERT INTO calendar_accounts (account_id, user_id, provider, name, color, config, active)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,true) RETURNING id`,
        [accountId, adminId, a.provider, a.name, a.color, JSON.stringify(a.config)]
      );
      calAccountIds.push(res.rows[0].id);
    }

    // 13b) ~12–15 встреч в ближайшие ±14 дней: часть внутренние (calendar_account_id
    // NULL, owner=admin), часть привязаны к demo-аккаунтам (кэш внешних событий).
    const MEETING_TITLES = [
      'Синхронизация команды', 'Встреча с клиентом', 'Планёрка отдела продаж',
      'Демонстрация продукта', 'Ревью спринта', 'Звонок с поставщиком',
      'Согласование договора', 'Интервью кандидата', 'Стратегическая сессия',
      'Ретроспектива', 'Обучение по продукту', 'Презентация для руководства',
      'Личная встреча', 'Обед с партнёром', 'Тренировка'
    ];
    const MEETING_LOCATIONS = [
      'Переговорная №1', 'Переговорная №2', 'Zoom', 'Google Meet',
      'Офис, 3 этаж', 'Кафе «Эспрессо»', null
    ];
    // час начала встречи (рабочее время), длительность 30–120 мин
    const meetingStart = (offsetDays) => {
      const d = new Date();
      d.setDate(d.getDate() + offsetDays);
      d.setHours(randInt(9, 18), pick([0, 15, 30]), 0, 0);
      return d;
    };
    const calMeetingCount = randInt(12, 15);
    for (let i = 0; i < calMeetingCount; i++) {
      const start = meetingStart(randInt(-14, 14));
      const durationMin = pick([30, 45, 60, 90, 120]);
      const end = new Date(start.getTime() + durationMin * 60 * 1000);
      // ~60% внутренние (owner=admin, без подключения), ~40% — кэш внешнего календаря
      const external = chance(0.4) && calAccountIds.length > 0;
      const calAccountId = external ? pick(calAccountIds) : null;
      await c.query(
        `INSERT INTO calendar_events
           (account_id, owner_user_id, calendar_account_id, title, start_at, end_at,
            all_day, location, external_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          accountId,
          external ? null : adminId,
          calAccountId,
          MEETING_TITLES[i % MEETING_TITLES.length],
          start.toISOString(),
          end.toISOString(),
          false,
          pick(MEETING_LOCATIONS),
          external ? `demo-ext-${calAccountId}-${i}` : `demo-int-${i}`
        ]
      );
    }

    await c.query('COMMIT');

    // ---- итоговые counts ----
    const summary = await c.query(
      `SELECT ot.key, COUNT(*)::int AS cnt
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.account_id = $1 AND r.data->>'_demo' = 'true'
        GROUP BY ot.key ORDER BY ot.key`,
      [accountId]
    );
    const actionsCnt = await c.query(
      `SELECT type, COUNT(*)::int AS cnt FROM record_actions ra
         JOIN records r ON r.id = ra.record_id
        WHERE r.data->>'_demo' = 'true' GROUP BY type ORDER BY type`
    );
    const timeCnt = await c.query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(minutes),0)::int AS mins FROM time_entries te
         JOIN records r ON r.id = te.record_id WHERE r.data->>'_demo' = 'true'`
    );
    const usersCnt = await c.query(
      `SELECT COUNT(*)::int AS cnt FROM users WHERE account_id = $1 AND login LIKE 'demo\\_%'`,
      [accountId]
    );
    // Почта: ящики + письма основного ящика по папкам.
    const mailboxesCnt = await c.query(
      `SELECT COUNT(*)::int AS cnt FROM email_mailboxes WHERE account_id = $1`,
      [accountId]
    );
    const mailFolders = await c.query(
      `SELECT folder, COUNT(*)::int AS cnt FROM email_messages
        WHERE mailbox_id = $1 GROUP BY folder ORDER BY folder`,
      [mainBox.id]
    );
    const mailStarred = await c.query(
      `SELECT COUNT(*)::int AS cnt FROM email_messages
        WHERE mailbox_id = $1 AND is_starred AND folder <> 'trash'`,
      [mainBox.id]
    );
    const mailAttach = await c.query(
      `SELECT COUNT(*)::int AS cnt FROM email_attachments a
         JOIN email_messages m ON m.id = a.message_id WHERE m.mailbox_id = $1`,
      [mainBox.id]
    );
    // Календарь: подключения + встречи (внутренние/внешние) основного пользователя.
    const calAccCnt = await c.query(
      `SELECT COUNT(*)::int AS cnt FROM calendar_accounts WHERE account_id = $1 AND user_id = $2`,
      [accountId, adminId]
    );
    const calEvCnt = await c.query(
      `SELECT
         COUNT(*) FILTER (WHERE calendar_account_id IS NULL)::int AS internal,
         COUNT(*) FILTER (WHERE calendar_account_id IS NOT NULL)::int AS external
       FROM calendar_events WHERE account_id = $1`,
      [accountId]
    );

    console.log('\nseed-demo: готово ✓');
    console.log(`  удалено прошлых demo-записей: ${delRecords.rowCount}`);
    console.log(`  demo-пользователей: ${usersCnt.rows[0].cnt}`);
    console.log(`  demo-команд: ${teamIdList.length} (${DEMO_TEAMS.join(', ')})`);
    console.log('  записи по типам:');
    for (const r of summary.rows) console.log(`    ${r.key.padEnd(10)} ${r.cnt}`);
    console.log('  лента (record_actions):');
    for (const r of actionsCnt.rows) console.log(`    ${r.type.padEnd(14)} ${r.cnt}`);
    console.log(`  учёт времени: ${timeCnt.rows[0].cnt} записей, ${timeCnt.rows[0].mins} мин`);
    console.log(`  виртуальные ящики записей: ${recordInboxMails} входящих письма в лентах сделок/задач`);
    console.log(`  ИИ-агент: 1 (${DEMO_AGENT_PREFIX}Менеджер продаж) + ${AI_SOURCES.length} источника`);
    console.log(`  почта: ящиков ${mailboxesCnt.rows[0].cnt}, писем в основном ящике ${mailMsgCount} (${mainBox.email})`);
    console.log('    письма по папкам:');
    for (const r of mailFolders.rows) console.log(`      ${r.folder.padEnd(8)} ${r.cnt}`);
    console.log(`      starred  ${mailStarred.rows[0].cnt} (виртуальная), вложений ${mailAttach.rows[0].cnt}`);
    console.log(`    метки: ${demoLabelIds.length} (${DEMO_LABELS.map((l) => l.name).join(', ')}), назначений ${mailLabelAssignments}`);
    console.log(`  календарь: подключений ${calAccCnt.rows[0].cnt} (Google «Личный», Yandex «Работа»), ` +
      `встреч ${calEvCnt.rows[0].internal + calEvCnt.rows[0].external} ` +
      `(внутренних ${calEvCnt.rows[0].internal}, внешних ${calEvCnt.rows[0].external})`);
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('seed-demo failed:', e.message);
    console.error(e.stack);
    process.exit(1);
  }
});
