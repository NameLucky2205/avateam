import express, { type NextFunction, type Request, type Response } from 'express';
import { requireAuth, requireRole } from './auth/middleware.js';

// ─────────────────────────────────────────────────────────────────────────
// Самодокументирование REST API (PlanFix §API): курируемый документ OpenAPI 3.0
// + встроенный Swagger UI. Один файл, без новых npm-зависимостей.
//
// • Документ собран ВРУЧНУЮ (а не сгенерирован из роутов) — описываем реально
//   существующие основные ресурсы из server.ts плюс планируемые /records/search
//   и /records/batch (их монтирует параллельно оркестратор).
// • Роутер монтируется ДО гейта requireAuth, поэтому оба маршрута (/openapi.json
//   и /docs) публичны и собственной аутентификации не добавляют.
// • Тип документа — Record<string, unknown>, чтобы res.json() принимал его без
//   конфликтов с `as const`-литералами.
// ─────────────────────────────────────────────────────────────────────────

// ─── Переиспользуемые ответы об ошибках (ссылки на components.schemas.Error) ──
const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const RESP_400 = errorResponse('Ошибка валидации входных данных');
const RESP_401 = errorResponse('Требуется вход (нет/невалидный Bearer-токен)');
const RESP_403 = errorResponse('Недостаточно прав');
const RESP_404 = errorResponse('Ресурс не найден');

// ─── Тело запроса по ссылке на схему компонента ───────────────────────────────
const jsonBody = (schemaRef: string, required = true) => ({
  required,
  content: { 'application/json': { schema: { $ref: schemaRef } } },
});

// ─── JSON-ответ 200/201 по ссылке на схему компонента ─────────────────────────
const jsonResponse = (description: string, schemaRef: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: schemaRef } } },
});

// ─────────────────────────────────────────────────────────────────────────
// Документ OpenAPI 3.0.3
// ─────────────────────────────────────────────────────────────────────────
const document: Record<string, unknown> = {
  openapi: '3.0.3',
  info: {
    title: 'TeamERP API',
    version: '0.1.0',
    description:
      'Компактный REST поверх метамодели TeamERP/AVATEAM: записи (records) любых ' +
      'типов объектов, статусы и переходы, комментарии и время, омниканал, почта, ' +
      'вебхуки и администрирование метамодели. Аутентификация — Bearer-токен сессии.',
  },
  servers: [{ url: '/api' }],

  // Глобально требуем bearerAuth; публичные операции переопределяют security: [].
  security: [{ bearerAuth: [] }],

  tags: [
    { name: 'Auth', description: 'Вход, выход, текущий пользователь' },
    { name: 'Records', description: 'Записи: CRUD, статусы, комментарии, время, поиск, пакеты' },
    { name: 'Object Types', description: 'Метамодель: типы объектов и их конструктор' },
    { name: 'Data Tags', description: 'Метки данных и агрегаты' },
    { name: 'Webhooks', description: 'Исходящие вебхуки (owner/admin)' },
    { name: 'Email', description: 'Email-привязки адресов к объектам' },
    { name: 'Notifications', description: 'Уведомления текущего пользователя' },
    { name: 'Users', description: 'Пользователи аккаунта' },
  ],

  paths: {
    // ─── Auth ───────────────────────────────────────────────────────────────
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Вход по логину и паролю',
        description: 'Публичная операция. Возвращает токен сессии и профиль пользователя.',
        security: [], // переопределяем глобальный bearerAuth — вход публичен
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['login', 'password'],
                properties: {
                  login: { type: 'string', example: 'admin' },
                  password: { type: 'string', format: 'password' },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Успешный вход',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    token: { type: 'string' },
                    user: { $ref: '#/components/schemas/SessionUser' },
                  },
                },
              },
            },
          },
          400: RESP_400,
          401: errorResponse('Неверный логин или пароль'),
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Завершить текущую сессию',
        responses: {
          200: jsonResponse('Сессия завершена', '#/components/schemas/Ok'),
          401: RESP_401,
        },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Текущий пользователь',
        responses: {
          200: jsonResponse('Профиль текущего пользователя', '#/components/schemas/SessionUser'),
          401: RESP_401,
        },
      },
    },

    // ─── Records ──────────────────────────────────────────────────────────────
    '/records': {
      get: {
        tags: ['Records'],
        summary: 'Список записей по типу объекта',
        parameters: [
          {
            name: 'type',
            in: 'query',
            required: true,
            schema: { type: 'string' },
            description: 'Ключ типа объекта (object_types.key), например deal/task/contact',
          },
          {
            name: 'team',
            in: 'query',
            required: false,
            schema: { type: 'integer' },
            description: 'Фильтр по команде',
          },
        ],
        responses: {
          200: {
            description: 'Список записей (видимость зависит от роли и команд)',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Record' } },
              },
            },
          },
          400: RESP_400,
          401: RESP_401,
        },
      },
      post: {
        tags: ['Records'],
        summary: 'Создать запись',
        requestBody: jsonBody('#/components/schemas/RecordCreate'),
        responses: {
          201: jsonResponse('Запись создана', '#/components/schemas/Record'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },
    '/records/search': {
      post: {
        tags: ['Records'],
        summary: 'Расширенный поиск записей (планируется)',
        description:
          'Поиск с группами условий (logic AND/OR), сортировкой и пагинацией. ' +
          'Операцию монтирует параллельно оркестратор.',
        requestBody: jsonBody('#/components/schemas/RecordSearch'),
        responses: {
          200: jsonResponse('Постранично отфильтрованные записи', '#/components/schemas/PaginatedRecords'),
          400: RESP_400,
          401: RESP_401,
        },
      },
    },
    '/records/batch': {
      post: {
        tags: ['Records'],
        summary: 'Пакетное создание/обновление записей (планируется)',
        description: 'Один запрос: массив create и/или массив update. Монтирует оркестратор.',
        requestBody: jsonBody('#/components/schemas/RecordBatch'),
        responses: {
          200: {
            description: 'Результат пакетной операции',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    created: { type: 'array', items: { $ref: '#/components/schemas/Record' } },
                    updated: { type: 'array', items: { $ref: '#/components/schemas/Record' } },
                  },
                },
              },
            },
          },
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },
    '/records/{id}': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      get: {
        tags: ['Records'],
        summary: 'Одна запись',
        responses: {
          200: jsonResponse('Запись', '#/components/schemas/Record'),
          401: RESP_401,
          404: RESP_404,
        },
      },
      put: {
        tags: ['Records'],
        summary: 'Обновить запись (частично)',
        description:
          'Частичное обновление полей записи. На сервере смонтировано как PATCH; ' +
          'описано как PUT по требованию контракта (семантика — частичный патч).',
        requestBody: jsonBody('#/components/schemas/RecordUpdate'),
        responses: {
          200: jsonResponse('Обновлённая запись', '#/components/schemas/Record'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
      delete: {
        tags: ['Records'],
        summary: 'Удалить запись',
        responses: {
          200: jsonResponse('Запись удалена', '#/components/schemas/Ok'),
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
    },
    '/records/{id}/status': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      post: {
        tags: ['Records'],
        summary: 'Сменить статус записи',
        description: 'Переход по воркфлоу. comment обязателен, если у перехода require_comment.',
        requestBody: jsonBody('#/components/schemas/StatusChange'),
        responses: {
          200: jsonResponse('Запись после смены статуса', '#/components/schemas/Record'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
    },
    '/records/{id}/comment': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      post: {
        tags: ['Records'],
        summary: 'Добавить комментарий в ленту записи',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['text'],
                properties: {
                  text: { type: 'string', minLength: 1, maxLength: 20000 },
                  parentActionId: { type: 'integer', nullable: true, description: 'Ответ в треде' },
                  isHidden: { type: 'boolean', description: 'Внутренний/скрытый комментарий' },
                },
              },
            },
          },
        },
        responses: {
          201: jsonResponse('Запись с обновлённой лентой', '#/components/schemas/Record'),
          400: RESP_400,
          401: RESP_401,
          404: RESP_404,
        },
      },
    },
    '/records/{id}/time': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      get: {
        tags: ['Records'],
        summary: 'Учёт времени по записи',
        responses: {
          200: { description: 'Записи учёта времени', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
          401: RESP_401,
        },
      },
      post: {
        tags: ['Records'],
        summary: 'Добавить запись учёта времени',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['minutes'],
                properties: {
                  minutes: { type: 'integer', minimum: 1, description: 'Целое > 0, в пределах лимита' },
                  note: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Создана запись учёта времени', content: { 'application/json': { schema: { type: 'object' } } } },
          400: RESP_400,
          401: RESP_401,
        },
      },
    },
    '/actions/{id}/react': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' }, description: 'id действия/комментария ленты' },
      ],
      post: {
        tags: ['Records'],
        summary: 'Переключить реакцию на действие ленты',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['emoji'],
                properties: { emoji: { type: 'string', minLength: 1, maxLength: 16 } },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Актуальный набор реакций',
            content: { 'application/json': { schema: { type: 'object', properties: { reactions: { type: 'object' } } } } },
          },
          400: RESP_400,
          401: RESP_401,
        },
      },
    },

    // ─── Object Types ─────────────────────────────────────────────────────────
    '/object-types': {
      get: {
        tags: ['Object Types'],
        summary: 'Список типов объектов',
        responses: {
          200: { description: 'Типы объектов аккаунта', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
          401: RESP_401,
        },
      },
    },
    '/object-types/{key}': {
      parameters: [
        { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
      ],
      get: {
        tags: ['Object Types'],
        summary: 'Один тип объекта (поля, статусы, переходы, кнопки)',
        responses: {
          200: { description: 'Описание типа объекта', content: { 'application/json': { schema: { type: 'object' } } } },
          401: RESP_401,
          404: RESP_404,
        },
      },
    },
    '/object-types/{key}/fields': {
      parameters: [
        { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
      ],
      post: {
        tags: ['Object Types'],
        summary: 'Добавить поле в тип объекта (owner/admin)',
        requestBody: jsonBody('#/components/schemas/FieldCreate'),
        responses: {
          201: { description: 'Поле создано', content: { 'application/json': { schema: { type: 'object' } } } },
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },
    '/object-types/{key}/statuses': {
      parameters: [
        { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
      ],
      post: {
        tags: ['Object Types'],
        summary: 'Добавить статус в тип объекта (owner/admin)',
        requestBody: jsonBody('#/components/schemas/NamedItem'),
        responses: {
          201: { description: 'Статус создан', content: { 'application/json': { schema: { type: 'object' } } } },
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },
    '/object-types/{key}/transitions': {
      parameters: [
        { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
      ],
      get: {
        tags: ['Object Types'],
        summary: 'Получить граф переходов статусов типа объекта с разметкой доступности для роли',
        responses: {
          200: { description: 'Граф переходов', content: { 'application/json': { schema: { type: 'object' } } } },
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
      post: {
        tags: ['Object Types'],
        summary: 'Добавить переход между статусами (owner/admin)',
        requestBody: jsonBody('#/components/schemas/NamedItem'),
        responses: {
          201: { description: 'Переход создан', content: { 'application/json': { schema: { type: 'object' } } } },
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },
    '/object-types/{key}/buttons': {
      parameters: [
        { name: 'key', in: 'path', required: true, schema: { type: 'string' } },
      ],
      post: {
        tags: ['Object Types'],
        summary: 'Добавить кнопку на карточку (owner/admin)',
        requestBody: jsonBody('#/components/schemas/NamedItem'),
        responses: {
          201: { description: 'Кнопка создана', content: { 'application/json': { schema: { type: 'object' } } } },
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },

    // ─── Data Tags ────────────────────────────────────────────────────────────
    '/data-tags': {
      get: {
        tags: ['Data Tags'],
        summary: 'Список меток данных аккаунта',
        responses: {
          200: { description: 'Метки данных', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
          401: RESP_401,
        },
      },
    },

    // ─── Webhooks ─────────────────────────────────────────────────────────────
    '/webhooks': {
      get: {
        tags: ['Webhooks'],
        summary: 'Список исходящих вебхуков (owner/admin, без секретов)',
        responses: {
          200: {
            description: 'Вебхуки аккаунта',
            content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Webhook' } } } },
          },
          401: RESP_401,
          403: RESP_403,
        },
      },
      post: {
        tags: ['Webhooks'],
        summary: 'Создать вебхук (owner/admin)',
        description: 'Секрет возвращается один раз в ответе на создание.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'url'],
                properties: {
                  name: { type: 'string', maxLength: 200 },
                  url: { type: 'string', maxLength: 2048 },
                  events: { type: 'array', items: { type: 'string' }, default: [] },
                },
              },
            },
          },
        },
        responses: {
          201: jsonResponse('Вебхук создан (с секретом)', '#/components/schemas/Webhook'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
        },
      },
    },
    '/webhooks/{id}': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      patch: {
        tags: ['Webhooks'],
        summary: 'Обновить вебхук (owner/admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  url: { type: 'string' },
                  events: { type: 'array', items: { type: 'string' } },
                  active: { type: 'boolean' },
                },
              },
            },
          },
        },
        responses: {
          200: jsonResponse('Обновлённый вебхук', '#/components/schemas/Webhook'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
      delete: {
        tags: ['Webhooks'],
        summary: 'Удалить вебхук (owner/admin)',
        responses: {
          200: jsonResponse('Удалён', '#/components/schemas/Ok'),
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
    },
    '/webhooks/{id}/deliveries': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      get: {
        tags: ['Webhooks'],
        summary: 'Журнал последних доставок вебхука (owner/admin)',
        responses: {
          200: { description: 'Доставки', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
          401: RESP_401,
          403: RESP_403,
        },
      },
    },

    // ─── Email bindings ───────────────────────────────────────────────────────
    '/email-bindings': {
      get: {
        tags: ['Email'],
        summary: 'Список email-привязок аккаунта',
        responses: {
          200: {
            description: 'Привязки адресов к объектам',
            content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/EmailBinding' } } } },
          },
          401: RESP_401,
        },
      },
      post: {
        tags: ['Email'],
        summary: 'Создать email-привязку (owner/admin)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['targetType', 'targetId', 'address'],
                properties: {
                  targetType: { type: 'string', description: "Тип цели или 'record'" },
                  targetId: { type: 'integer' },
                  address: { type: 'string', format: 'email' },
                  config: { type: 'object' },
                },
              },
            },
          },
        },
        responses: {
          201: jsonResponse('Привязка создана', '#/components/schemas/EmailBinding'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
          409: errorResponse('Адрес уже привязан'),
        },
      },
    },
    '/email-bindings/{id}': {
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'integer' } },
      ],
      delete: {
        tags: ['Email'],
        summary: 'Удалить email-привязку (owner/admin)',
        responses: {
          200: jsonResponse('Удалена', '#/components/schemas/Ok'),
          400: RESP_400,
          401: RESP_401,
          403: RESP_403,
          404: RESP_404,
        },
      },
    },

    // ─── Notifications ────────────────────────────────────────────────────────
    '/notifications': {
      get: {
        tags: ['Notifications'],
        summary: 'Уведомления текущего пользователя',
        parameters: [
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer' } },
        ],
        responses: {
          200: { description: 'Список уведомлений и счётчик непрочитанных', content: { 'application/json': { schema: { type: 'object' } } } },
          401: RESP_401,
        },
      },
    },
    '/notifications/read': {
      post: {
        tags: ['Notifications'],
        summary: 'Пометить уведомления прочитанными',
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  ids: { type: 'array', items: { type: 'integer' }, description: 'Пусто — все' },
                },
              },
            },
          },
        },
        responses: {
          200: jsonResponse('Готово', '#/components/schemas/Ok'),
          401: RESP_401,
        },
      },
    },

    // ─── Users ────────────────────────────────────────────────────────────────
    '/users': {
      get: {
        tags: ['Users'],
        summary: 'Пользователи аккаунта (для исполнителей)',
        responses: {
          200: { description: 'Список пользователей', content: { 'application/json': { schema: { type: 'array', items: { type: 'object' } } } } },
          401: RESP_401,
        },
      },
    },
  },

  // ─────────────────────────────────────────────────────────────────────────
  // Компоненты: схемы тел/ответов и схема безопасности
  // ─────────────────────────────────────────────────────────────────────────
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        description: 'Токен сессии из POST /auth/login в заголовке Authorization: Bearer <token>',
      },
    },
    schemas: {
      Ok: {
        type: 'object',
        properties: { ok: { type: 'boolean', example: true } },
      },
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string', description: 'Человекочитаемое сообщение об ошибке' },
          details: { description: 'Опциональные детали валидации (issues Zod)' },
        },
      },
      SessionUser: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          login: { type: 'string' },
          name: { type: 'string' },
          role: { type: 'string', enum: ['owner', 'admin', 'member'] },
        },
      },
      Record: {
        type: 'object',
        description: 'Запись произвольного типа объекта (значения кастомных полей — в data).',
        properties: {
          id: { type: 'integer' },
          objectTypeKey: { type: 'string' },
          title: { type: 'string' },
          statusKey: { type: 'string', nullable: true },
          teamId: { type: 'integer', nullable: true },
          projectId: { type: 'integer', nullable: true },
          counterpartyId: { type: 'integer', nullable: true },
          parentId: { type: 'integer', nullable: true },
          data: { type: 'object', additionalProperties: true },
          assigneeIds: { type: 'array', items: { type: 'integer' } },
          startAt: { type: 'string', nullable: true },
          dueAt: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      RecordCreate: {
        type: 'object',
        required: ['objectTypeKey'],
        properties: {
          objectTypeKey: { type: 'string', minLength: 1 },
          title: { type: 'string', default: '' },
          statusKey: { type: 'string' },
          teamId: { type: 'integer', nullable: true },
          projectId: { type: 'integer', nullable: true },
          counterpartyId: { type: 'integer', nullable: true },
          parentId: { type: 'integer', nullable: true },
          data: { type: 'object', additionalProperties: true, default: {} },
          assigneeIds: { type: 'array', items: { type: 'integer' }, default: [] },
          startAt: { type: 'string', nullable: true },
          dueAt: { type: 'string', nullable: true },
        },
      },
      RecordUpdate: {
        type: 'object',
        description: 'Частичное обновление записи (все поля опциональны).',
        properties: {
          title: { type: 'string' },
          data: { type: 'object', additionalProperties: true },
          teamId: { type: 'integer', nullable: true },
          projectId: { type: 'integer', nullable: true },
          counterpartyId: { type: 'integer', nullable: true },
          startAt: { type: 'string', nullable: true },
          dueAt: { type: 'string', nullable: true },
        },
      },
      StatusChange: {
        type: 'object',
        required: ['statusKey'],
        properties: {
          statusKey: { type: 'string', minLength: 1 },
          comment: {
            type: 'string',
            maxLength: 20000,
            description: 'Обязателен, если у перехода включён require_comment',
          },
        },
      },
      FieldCreate: {
        type: 'object',
        required: ['key', 'name', 'type'],
        properties: {
          key: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          type: { type: 'string', minLength: 1, description: 'Один из FIELD_TYPES' },
          options: { type: 'object', additionalProperties: true, default: {} },
          setName: { type: 'string', default: 'Общий' },
        },
      },
      NamedItem: {
        type: 'object',
        description: 'Обобщённый конструктор (статус/переход/кнопка): минимум имя/ключ.',
        properties: {
          key: { type: 'string' },
          name: { type: 'string' },
          label: { type: 'string' },
        },
      },
      // Фильтр поиска: группа условий с логикой AND/OR.
      SearchFilterItem: {
        type: 'object',
        required: ['field', 'op', 'value'],
        properties: {
          field: { type: 'string' },
          op: { type: 'string', description: 'eq/ne/gt/lt/contains и т.п.' },
          value: { description: 'Значение сравнения (любого типа)' },
        },
      },
      SearchFilter: {
        type: 'object',
        required: ['logic', 'items'],
        properties: {
          logic: { type: 'string', enum: ['AND', 'OR'] },
          items: { type: 'array', items: { $ref: '#/components/schemas/SearchFilterItem' } },
        },
      },
      RecordSearch: {
        type: 'object',
        required: ['filter'],
        properties: {
          objectTypeKey: { type: 'string' },
          filter: { $ref: '#/components/schemas/SearchFilter' },
          sort: { type: 'string', description: 'Например title:asc' },
          page: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
          withTotal: {
            type: 'boolean',
            default: true,
            description:
              'Считать ли общее число подходящих записей. false — meta.total придёт null; ' +
              'полезно при догрузке страниц, где цифра нужна только с первой.',
          },
        },
      },
      RecordBatch: {
        type: 'object',
        description: 'Пакетная операция: создание и/или обновление записей за один запрос.',
        properties: {
          create: { type: 'array', items: { $ref: '#/components/schemas/RecordCreate' } },
          update: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'patch'],
              properties: {
                id: { type: 'integer' },
                patch: { $ref: '#/components/schemas/RecordUpdate' },
              },
            },
          },
        },
      },
      PaginatedRecords: {
        type: 'object',
        required: ['data', 'meta'],
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/Record' } },
          meta: {
            type: 'object',
            required: ['total', 'page', 'limit'],
            properties: {
              total: {
                type: 'integer',
                nullable: true,
                description: 'null — общее число не запрашивали (withTotal: false).',
              },
              page: { type: 'integer' },
              limit: { type: 'integer' },
            },
          },
        },
      },
      Webhook: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
          url: { type: 'string' },
          events: { type: 'array', items: { type: 'string' } },
          active: { type: 'boolean' },
          secret: { type: 'string', description: 'Возвращается только при создании' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      EmailBinding: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          targetType: { type: 'string' },
          targetId: { type: 'integer' },
          address: { type: 'string', format: 'email' },
          config: { type: 'object', additionalProperties: true },
          isActive: { type: 'boolean' },
        },
      },
    },
  },
};

// ─────────────────────────────────────────────────────────────────────────
// Офлайн HTML-страница документации без внешних CDN (air-gap safe).
// ─────────────────────────────────────────────────────────────────────────
function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderOfflineDocsHtml(): string {
  const info = (document.info ?? {}) as { title?: string; version?: string; description?: string };
  const paths = (document.paths ?? {}) as Record<string, Record<string, { summary?: string; tags?: string[] }>>;
  const rows: string[] = [];
  for (const [path, ops] of Object.entries(paths)) {
    for (const [method, op] of Object.entries(ops)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method.toLowerCase())) continue;
      const summary = typeof op?.summary === 'string' ? op.summary : '';
      const tag = Array.isArray(op?.tags) && typeof op.tags[0] === 'string' ? op.tags[0] : '';
      rows.push(
        `<tr><td><code>${escapeHtml(method.toUpperCase())}</code></td>`
        + `<td><code>${escapeHtml(path)}</code></td>`
        + `<td>${escapeHtml(tag)}</td>`
        + `<td>${escapeHtml(summary)}</td></tr>`,
      );
    }
  }
  return `<!DOCTYPE html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(info.title ?? 'TeamERP API')} — документация</title>
    <style>
      body { margin: 0; padding: 24px; font-family: system-ui, -apple-system, sans-serif; background: #fafafa; color: #111827; }
      main { max-width: 1080px; margin: 0 auto; }
      h1 { margin: 0 0 8px; font-size: 24px; }
      p { color: #4b5563; }
      a { color: #1d4ed8; }
      table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e5e7eb; margin-top: 16px; }
      th, td { padding: 8px 12px; border-bottom: 1px solid #e5e7eb; text-align: left; font-size: 14px; }
      th { background: #f3f4f6; font-weight: 600; }
      code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 13px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(info.title ?? 'TeamERP API')} <small>${escapeHtml(info.version ?? '')}</small></h1>
      <p>Машиночитаемая спецификация OpenAPI 3.0: <a href="/api/openapi.json">/api/openapi.json</a></p>
      <table>
        <thead><tr><th>Метод</th><th>Путь</th><th>Раздел</th><th>Описание</th></tr></thead>
        <tbody>${rows.join('\n')}</tbody>
      </table>
    </main>
  </body>
</html>`;
}

const OFFLINE_DOCS_HTML = renderOfflineDocsHtml();

// ─────────────────────────────────────────────────────────────────────────
// Роутер: в production доступ к /api/docs и /api/openapi.json закрыт для
// анонимов и обычных пользователей (только owner/admin); в dev/test доступен.
// ─────────────────────────────────────────────────────────────────────────
export const openapiRouter: express.Router = express.Router();

const requireDocsAccessInProd = (req: Request, res: Response, next: NextFunction): void => {
  if (process.env.NODE_ENV !== 'production') {
    next();
    return;
  }
  requireAuth(req, res, () => requireRole('owner', 'admin')(req, res, next));
};

// GET /api/openapi.json — машиночитаемая спецификация OpenAPI 3.0.
openapiRouter.get('/openapi.json', requireDocsAccessInProd, (_req: Request, res: Response) => {
  res.json(document);
});

// GET /api/docs — офлайн-страница документации поверх /api/openapi.json (без внешнего CDN).
openapiRouter.get('/docs', requireDocsAccessInProd, (_req: Request, res: Response) => {
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.type('html').send(OFFLINE_DOCS_HTML);
});
