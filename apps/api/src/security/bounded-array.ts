import { PARTY_VERIFIED_FIELDS, type PartyVerifiedField, t } from '@avateam/shared';
import { z, type ZodTypeAny } from 'zod';

/**
 * Предел длины внешнего массива до поэлементного разбора.
 *
 * В Zod 3 `z.array().max(n)` добавляет issue и всё равно вызывает схему
 * каждого элемента. Тело в пределах 5 МБ может содержать сотни тысяч
 * невалидных элементов: массив issues раздувает память и роняет процесс.
 * Здесь длина больше предела отклоняется одним issue, элементы не читаются.
 * Число поэлементных ошибок тоже ограничено: после порога разбор останавливается.
 *
 * Числовые потолки, которые уже стояли на схемах, сохранены. Новые выбраны
 * выше того, что шлёт текущий веб-клиент, и ниже объёма, который умещается
 * в тело 5 МБ. Проверка элемента (тип, знак, формат) не ужесточалась.
 */

/** Поэлементных issues в одном ответе, плюс не больше одного сообщения об обрезке. */
export const EXTERNAL_ARRAY_ISSUE_CAP = 8;

/**
 * POST /api/notifications/read — `ids`.
 * Список уведомлений режется на 200, колокольчик шлёт одно id или окно 30.
 * Без `ids` или с пустым массивом по-прежнему помечаются все непрочитанные.
 */
export const NOTIFICATION_READ_IDS_MAX = 200;

/**
 * PUT /api/notifications/prefs — `mutedTypes`.
 * В интерфейсе около 16 известных типов. Это проверка только длины:
 * не-массив и отбор строк остаются в `setPrefs`.
 */
export const NOTIFICATION_MUTED_TYPES_MAX = 64;

/**
 * POST /api/calendar/events/:id/invite — `userIds`.
 * Клиент отмечает сотрудников. 1000 покрывает крупный справочник и не
 * доходит до разбора сотен тысяч адресов.
 */
export const CALENDAR_INVITE_USER_IDS_MAX = 1000;

/** Те же приглашения — произвольные `emails` сверх сотрудников. */
export const CALENDAR_INVITE_EMAILS_MAX = 500;

/** Создание/правка CRM-встречи: прежний предел participantIds `.max(100)`. */
export const MEETING_PARTICIPANT_IDS_MAX = 100;

/** Комментарий с файлами: прежний предел attachmentIds `.max(20)`. */
export const COMMENT_ATTACHMENT_IDS_MAX = 20;

/** POST /api/mail/messages — файлы записи. Прежний потолок `.max(20)`. */
export const MAIL_RECORD_ATTACHMENT_IDS_MAX = 20;

/**
 * POST /api/mail/messages/batch — `ids`. Прежний потолок `.max(500)`.
 * Страница списка — до 100 веток; пустой массив по-прежнему валиден.
 */
export const MAIL_BATCH_IDS_MAX = 500;

/** POST /api/mail/messages/category — `ids`. Прежние `.min(1).max(500)`. */
export const MAIL_CATEGORY_IDS_MAX = 500;

/**
 * Конвертация письма в задачу — `assigneeIds`.
 * Диалог шлёт 0 или 1. 20 совпадает с потолком исполнителей карточки.
 */
export const MAIL_CONVERT_ASSIGNEE_IDS_MAX = 20;

/**
 * PUT field-permissions. Конструктор шлёт каждое поле × роли admin и member.
 * 2000 строк — до 1000 полей.
 */
export const ADMIN_FIELD_PERMISSIONS_MAX = 2000;

/**
 * PUT /api/object-types/:key/permissions и row-scopes.
 * Интерфейс шлёт ровно две роли, admin и member.
 */
export const ADMIN_ROLE_PERMISSIONS_MAX = 20;

/**
 * Создание и правка пользователя — `sections`.
 * В каталоге 11 ключей. Прежний потолок `.max(50)`, null по-прежнему «все разделы».
 */
export const ADMIN_USER_SECTIONS_MAX = 50;

/**
 * Шаблон планировщика — `assigneeIds`.
 * Целые без требования «положительное»: так схема работала раньше,
 * существование id проверяет модель.
 */
export const PLANNER_ASSIGNEE_IDS_MAX = 50;

export interface BoundedArrayOptions {
  /** Включительно. По умолчанию 0. */
  min?: number;
  /** Сколько поэлементных ошибок отдать. По умолчанию EXTERNAL_ARRAY_ISSUE_CAP. */
  maxIssues?: number;
}

/**
 * Массив, у которого превышение длины не запускает разбор элементов.
 * `min` тоже проверяется до элементов: короче предела разбирать нечего полезного.
 */
export function boundedArray<T extends ZodTypeAny>(
  item: T,
  max: number,
  options: BoundedArrayOptions = {},
): z.ZodType<z.output<T>[], z.input<T>[]> {
  const min = options.min ?? 0;
  const maxIssues = options.maxIssues ?? EXTERNAL_ARRAY_ISSUE_CAP;
  if (!Number.isInteger(max) || max < 0) {
    throw new Error('boundedArray: max должен быть целым числом >= 0');
  }
  if (!Number.isInteger(min) || min < 0 || min > max) {
    throw new Error('boundedArray: min должен быть целым числом от 0 до max');
  }
  if (!Number.isInteger(maxIssues) || maxIssues < 1) {
    throw new Error('boundedArray: maxIssues должен быть целым числом >= 1');
  }

  // Возврат z.NEVER после addIssue останавливает дальнейшие refine,
  // чтобы sentinel не дошёл до обработчиков, ожидающих массив.
  return z.any().transform((value, ctx): z.output<T>[] => {
    if (!Array.isArray(value)) {
      ctx.addIssue(value === undefined
        ? { code: 'invalid_type', expected: 'array' }
        : { code: 'invalid_type', expected: 'array', message: 'ожидается массив' });
      return z.NEVER;
    }
    if (value.length > max) {
      ctx.addIssue({
        code: 'too_big',
        origin: 'array',
        maximum: max,
        inclusive: true,
        exact: false,
        message: `не больше ${max}`,
      });
      return z.NEVER;
    }
    if (value.length < min) {
      ctx.addIssue({
        code: 'too_small',
        origin: 'array',
        minimum: min,
        inclusive: true,
        exact: false,
        message: `не меньше ${min}`,
      });
      return z.NEVER;
    }

    const out: z.output<T>[] = [];
    let emitted = 0;
    let truncated = false;
    let hasNonUnrecognizedIssue = false;
    for (let i = 0; i < value.length; i++) {
      if (emitted >= maxIssues) {
        truncated = true;
        break;
      }
      const parsed = item.safeParse(value[i]);
      if (parsed.success) {
        out.push(parsed.data as z.output<T>);
        continue;
      }
      for (const issue of parsed.error.issues) {
        if (emitted >= maxIssues) {
          truncated = true;
          break;
        }
        emitted += 1;
        if (issue.code !== 'unrecognized_keys') hasNonUnrecognizedIssue = true;
        ctx.addIssue({ ...issue, path: [i, ...(issue.path ?? [])] });
      }
    }
    if (truncated) {
      ctx.addIssue({
        code: 'custom',
        message: `показаны первые ${maxIssues} ошибок элементов, остальные не разбирались`,
      });
    }
    // В Zod 4 handlePipeResult пропускает downstream .transform()/.pipe(), если все ошибки —
    // только unrecognized_keys. Возвращаем массив out (а не z.NEVER), чтобы sentinel не утек
    // в .transform(); safeParse всё равно вернёт failure за счёт добавленных issues.
    if (emitted > 0 || truncated) {
      return !truncated && !hasNonUnrecognizedIssue ? out : z.NEVER;
    }
    return out;
  });
}

/**
 * Отказ по длине для массива, который дальше фильтруется вручную, без Zod.
 * Не-массив не трогаем: вызывающий сохраняет свой прежний отказ.
 * Элементы не читаются.
 */
export function assertExternalArrayLength(value: unknown, max: number, field: string): void {
  if (!Array.isArray(value)) return;
  if (value.length > max) {
    throw Object.assign(new Error(t('{v0}: не больше {v1}', { v0: field, v1: max })), { status: 400 });
  }
}

const positiveId = z.number().int().positive();

export const notificationsReadSchema = z.object({
  ids: boundedArray(positiveId, NOTIFICATION_READ_IDS_MAX).optional(),
});

export const calendarInviteUserIdsSchema = boundedArray(positiveId, CALENDAR_INVITE_USER_IDS_MAX).optional();
export const calendarInviteEmailsSchema = boundedArray(z.string().email(), CALENDAR_INVITE_EMAILS_MAX).optional();

export const meetingParticipantIdsSchema = boundedArray(positiveId, MEETING_PARTICIPANT_IDS_MAX).optional();
export const commentAttachmentIdsSchema = boundedArray(positiveId, COMMENT_ATTACHMENT_IDS_MAX).optional();

export const mailRecordAttachmentIdsSchema = boundedArray(positiveId, MAIL_RECORD_ATTACHMENT_IDS_MAX).optional();
export const mailBatchIdsSchema = boundedArray(positiveId, MAIL_BATCH_IDS_MAX);
export const mailCategoryIdsSchema = boundedArray(positiveId, MAIL_CATEGORY_IDS_MAX, { min: 1 });
export const mailConvertAssigneeIdsSchema = boundedArray(positiveId, MAIL_CONVERT_ASSIGNEE_IDS_MAX).optional();

const managedRole = z.enum(['admin', 'member']);

export const fieldPermissionsSchema = boundedArray(z.object({
  fieldKey: z.string().min(1),
  role: managedRole,
  canView: z.boolean(),
  canEdit: z.boolean(),
}), ADMIN_FIELD_PERMISSIONS_MAX);

/** Права типа объекта без rowScope: лишнее поле по-прежнему отбрасывается. */
export const rolePermissionsSchema = boundedArray(z.object({
  role: managedRole,
  canView: z.boolean(),
  canCreate: z.boolean(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
}), ADMIN_ROLE_PERMISSIONS_MAX);

export const rolePermissionsWithScopeSchema = boundedArray(z.object({
  role: managedRole,
  canView: z.boolean(),
  canCreate: z.boolean(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
  rowScope: z.enum(['all', 'own', 'team']).optional(),
}), ADMIN_ROLE_PERMISSIONS_MAX);

export const adminUserSectionsSchema = boundedArray(
  z.string().min(1).max(60),
  ADMIN_USER_SECTIONS_MAX,
).nullable().optional();

export const plannerAssigneeIdsSchema = boundedArray(
  z.number().int(),
  PLANNER_ASSIGNEE_IDS_MAX,
).optional();

/**
 * PATCH /api/boards/:id/columns/order — `columnIds`.
 * Прежний потолок `.min(1).max(50)`: порядок колонок — весь ряд сразу.
 * Обычная доска короче; набор сверяет `checkedColumnOrder`.
 */
export const BOARD_COLUMN_IDS_MAX = 50;

/** POST /api/boards/archive и unarchive — `boardIds`. Прежний `.min(1).max(100)`. */
export const BOARD_ARCHIVE_IDS_MAX = 100;

/**
 * POST /api/boards/cards — `assigneeIds`.
 * Прежний `.max(20)`, поле по-прежнему optional. Диалог шлёт одного или никого.
 */
export const BOARD_QUICK_CARD_ASSIGNEE_IDS_MAX = 20;

/**
 * POST /api/records/export — `ids`.
 * Прежний `.max(10000)`, optional. Список на экране — страницы по 200
 * (`SERVER_PAGE_LIMIT`); 10000 совпадает с потолком строк выгрузки.
 * Нет `ids` по-прежнему выгружает тип по фильтру.
 */
export const RECORD_EXPORT_IDS_MAX = 10000;

/**
 * POST /api/records/:id/dadata/verify — `apply`.
 * Прежний `.max(10).default([])`. В каталоге 5 полей сверки; дубли до 10
 * по-прежнему допустимы. Пустое тело даёт [].
 */
export const DADATA_APPLY_FIELDS_MAX = 10;

/**
 * POST /api/inbound/email/webhook — `to`.
 * Шлюз и сиды шлют один адрес: строку `{type}-{id}@domain` либо массив из одного.
 * Маршрут берёт первый подходящий и на каждый адрес делает поиск записи.
 * 50 покрывает To+Cc одного письма и небольшое расширение алиаса.
 * Строка без массива по-прежнему принимается: её размер держит предел тела 5 МБ.
 * Число адресов на боевом ящике не измерялось.
 */
export const INBOUND_EMAIL_RECIPIENTS_MAX = 50;

export const boardColumnIdsSchema = boundedArray(
  positiveId,
  BOARD_COLUMN_IDS_MAX,
  { min: 1 },
);

export const boardArchiveIdsSchema = boundedArray(
  positiveId,
  BOARD_ARCHIVE_IDS_MAX,
  { min: 1 },
);

export const boardQuickCardAssigneeIdsSchema = boundedArray(
  positiveId,
  BOARD_QUICK_CARD_ASSIGNEE_IDS_MAX,
).optional();

export const recordExportIdsSchema = boundedArray(
  positiveId,
  RECORD_EXPORT_IDS_MAX,
).optional();

const partyVerifiedFieldSchema = z.enum(
  PARTY_VERIFIED_FIELDS.map(([key]) => key) as [PartyVerifiedField, ...PartyVerifiedField[]],
);

export const dadataApplyFieldsSchema = boundedArray(
  partyVerifiedFieldSchema,
  DADATA_APPLY_FIELDS_MAX,
).default([]);

/**
 * POST /api/document-workflows/onec/parties — `inns`.
 * Прежние `.min(1).max(2000)`, regex ИНН 10 или 12 цифр. Только owner/admin.
 * Клиент шлёт отмеченные ИНН из предпросмотра, не сотни тысяч строк.
 */
export const ONEC_PARTY_INNS_MAX = 2000;

/** POST /api/document-workflows/inn-duplicates/merge — `groups`. Прежние `.min(1).max(100)`. */
export const INN_DUPLICATE_GROUPS_MAX = 100;

/** Вложенный `sourceIds` той же операции. Прежние `.min(1).max(20)`. */
export const INN_DUPLICATE_SOURCES_MAX = 20;

/**
 * PUT /api/helpdesk/reply-templates. Прежний `.max(50)`.
 * Тело — сам массив. Пустой список по-прежнему допустим.
 * Сообщение длины стало общим «не больше 50»; тексты элементов сохранены.
 */
export const HELPDESK_TEMPLATES_MAX = 50;

/**
 * POST/PATCH /api/channel-bots — `assigneeIds`.
 * Прежний `.max(20)`, поле optional. Пустой массив по-прежнему значит «без операторов».
 * Прежняя фраза «Не больше 20 операторов линии» заменена общим сообщением длины.
 */
export const CHANNEL_BOT_ASSIGNEE_IDS_MAX = 20;

/**
 * POST/PATCH /api/webhooks — `events`.
 * Прежний `.max(50)`. У создания по-прежнему default [], у правки optional.
 */
export const WEBHOOK_EVENTS_MAX = 50;

/**
 * POST/PATCH /api/workflows — `steps`.
 * Прежний `.max(200)` на `z.record(z.unknown())`. Глубокую форму по-прежнему
 * проверяет model.normalizeSteps. У создания default [], у правки optional.
 */
export const WORKFLOW_STEPS_MAX = 200;

/**
 * POST/PUT /api/dev/wiki `blocks` и PATCH `boards`.
 * Прежний MAX_BLOCKS = 60. Пустой список блоков по-прежнему допустим.
 */
export const WIKI_BLOCKS_MAX = 60;

/**
 * POST /api/report-subscriptions — `recipients`.
 * Прежние `.min(1).max(20)`, та же проверка адреса. Диалог шлёт адреса из одной строки.
 */
export const REPORT_SUBSCRIPTION_RECIPIENTS_MAX = 20;

/**
 * Конфиг отчёта — `formulas`. Прежний `.max(4)`, поле optional.
 * Клиент режет список той же константой MAX_FORMULA_COLUMNS = 4.
 * Потолки name 60 и expr 2000 остаются на элементе.
 */
export const REPORT_FORMULAS_MAX = 4;

export const onecPartyInnsSchema = boundedArray(
  z.string().regex(/^\d{10}(\d{2})?$/),
  ONEC_PARTY_INNS_MAX,
  { min: 1 },
);

const innDuplicateIdSchema = z.coerce.number().int().positive().safe();

export const innDuplicateSourceIdsSchema = boundedArray(
  innDuplicateIdSchema,
  INN_DUPLICATE_SOURCES_MAX,
  { min: 1 },
);

/** Лишние ключи группы по-прежнему отбрасываются, как у прежнего z.object без strict. */
export const innDuplicateGroupsSchema = boundedArray(
  z.object({
    targetId: innDuplicateIdSchema,
    sourceIds: innDuplicateSourceIdsSchema,
  }),
  INN_DUPLICATE_GROUPS_MAX,
  { min: 1 },
);

export const helpdeskReplyTemplatesSchema = boundedArray(z.object({
  id: z.string().max(40).optional(),
  title: z.string().trim().min(1, 'У шаблона нужно название').max(80),
  text: z.string().trim().min(1, 'Шаблон пустой').max(4000),
}), HELPDESK_TEMPLATES_MAX);

export const channelBotAssigneeIdsSchema = boundedArray(
  z.number().int().positive(),
  CHANNEL_BOT_ASSIGNEE_IDS_MAX,
);

export const webhookEventsSchema = boundedArray(
  z.string().min(1).max(100),
  WEBHOOK_EVENTS_MAX,
);

export const workflowStepsSchema = boundedArray(
  z.record(z.string(), z.unknown()),
  WORKFLOW_STEPS_MAX,
);

export const wikiBlockItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), html: z.string().max(200_000) }),
  z.object({
    type: z.literal('board'),
    boardId: z.number().int().positive(),
    view: z.enum(['columns', 'summary']),
  }),
]);

export const wikiBlocksSchema = boundedArray(wikiBlockItemSchema, WIKI_BLOCKS_MAX);

export const wikiBoardRefSchema = z.object({
  boardId: z.number().int().positive(),
  view: z.enum(['columns', 'summary']),
});

export const wikiBoardsSchema = boundedArray(wikiBoardRefSchema, WIKI_BLOCKS_MAX);

const subscriptionEmailSchema = z.string().trim().min(3).max(320).regex(
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  'Неверный адрес',
);

export const reportSubscriptionRecipientsSchema = boundedArray(
  subscriptionEmailSchema,
  REPORT_SUBSCRIPTION_RECIPIENTS_MAX,
  { min: 1 },
);

export const reportFormulasSchema = boundedArray(z.object({
  name: z.string().min(1).max(60),
  expr: z.string().min(1).max(2000),
}), REPORT_FORMULAS_MAX);

const inboundEmailRecipientsSchema = boundedArray(z.string(), INBOUND_EMAIL_RECIPIENTS_MAX);

/**
 * Строка или массив строк. Длинный массив отвергается до чтения элементов.
 * Одна строка не режется этим потолком.
 */
export const inboundEmailToSchema: z.ZodType<string | string[]> = z.any().superRefine((value, ctx) => {
  if (typeof value === 'string') return;
  const parsed = inboundEmailRecipientsSchema.safeParse(value);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
  }
});
