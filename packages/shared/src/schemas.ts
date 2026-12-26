import { z } from 'zod';
import { MAX_RETURN_NOTE_LEN, taskReturnReasonSchema } from './task-return-reason.js';

/**
 * Дата-время записи: пустое значение допустимо, мусор — нет.
 *
 * Раньше строка уходила в SQL как есть, и «not-a-date» возвращалось человеку
 * пятисоткой с текстом ошибки драйвера PostgreSQL. Это и непонятно, и лишнее:
 * наружу не должно попадать устройство базы.
 */
const dateTimeField = z
  .string()
  .refine((v) => v === '' || !Number.isNaN(Date.parse(v)), { message: 'Некорректная дата' })
  .nullable()
  .optional();

/** Название записи: пустое название превращает список в набор «(без названия)». */
const requiredTitle = z.string().trim().min(1, 'Название обязательно').max(500);

/** Права проекта хранятся отдельно от редактируемых пользовательских полей. */
export const projectVisibilitySchema = z.object({
  mode: z.enum(['all', 'private', 'selected']),
  userIds: z.array(z.number().int().positive()).max(1000).default([]),
}).strict().superRefine((value, ctx) => {
  if (value.mode === 'selected' && value.userIds.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['userIds'], message: 'Выберите сотрудников, которым будет виден проект' });
  }
});
export type ProjectVisibilityInput = z.infer<typeof projectVisibilitySchema>;
export interface ProjectVisibilityInfo extends ProjectVisibilityInput {
  ownerId: number | null;
  canManage: boolean;
}

// Создание/обновление записи (значения кастомных полей — произвольный JSON, валидируются по метамодели на сервере).
export const recordCreateSchema = z.object({
  objectTypeKey: z.string().min(1),
  title: requiredTitle,
  statusKey: z.string().optional(),
  teamId: z.number().int().nullable().optional(),
  projectId: z.number().int().nullable().optional(),
  projectVisibility: projectVisibilitySchema.optional(),
  counterpartyId: z.number().int().nullable().optional(),
  parentId: z.number().int().nullable().optional(),
  data: z.record(z.string(), z.unknown()).default({}),
  assigneeIds: z.array(z.number().int()).default([]),
  startAt: dateTimeField,
  dueAt: dateTimeField
}).strict();
export type RecordCreate = z.infer<typeof recordCreateSchema>;

export const recordUpdateSchema = z.object({
  title: requiredTitle.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  /**
   * Постановщик. Меняется, когда задачу передают другому владельцу: до этого
   * «кто это придумал» правился только в базе. Снять постановщика нельзя —
   * он обязателен, поэтому null здесь не принимается.
   */
  authorId: z.number().int().positive().optional(),
  teamId: z.number().int().nullable().optional(),
  projectId: z.number().int().nullable().optional(),
  projectVisibility: projectVisibilitySchema.optional(),
  counterpartyId: z.number().int().nullable().optional(),
  /** Родитель: привязка задачи к «эпику». null — отвязать. */
  parentId: z.number().int().nullable().optional(),
  startAt: dateTimeField,
  dueAt: dateTimeField
// Строго: неизвестное поле — ошибка, а не молчаливый пропуск.
//
// PATCH с {"statusId":"нет"} отвечал 200 и не менял ничего: поле не входит в
// схему, zod его отбрасывал, и человек считал, что сохранил. Тихо принять и не
// сделать — хуже, чем отказать.
}).strict();
export type RecordUpdate = z.infer<typeof recordUpdateSchema>;

/** Канонические итоги закрытия задачи разработки (GitLab #332, #354). */
export const taskResolutionSchema = z.enum(['done', 'wont_do', 'duplicate', 'cannot_reproduce']);
export type TaskResolution = z.infer<typeof taskResolutionSchema>;

export const statusChangeSchema = z.object({
  statusKey: z.string().min(1),
  // Комментарий перехода: обязателен, если у перехода включён require_comment.
  comment: z.string().max(20000).optional(),
  // Согласие закрыть открытые подзадачи вместе с записью (жучок №226): без
  // него переход в завершающий статус при открытых подзадачах — 409 open_children.
  closeChildren: z.boolean().optional(),
  // Итог закрытия (GitLab #332): done / wont_do / duplicate / cannot_reproduce.
  resolution: taskResolutionSchema.optional(),
  // Причина возврата с проверки или из закрытых (GitLab #404).
  returnReason: taskReturnReasonSchema.optional(),
  returnNote: z.string().max(MAX_RETURN_NOTE_LEN).optional(),
});

// Поиск (Filter DSL). filter/sort — свободная структура, строгая валидация и
// компиляция в SQL на сервере (apps/api/src/filter.ts, whitelist полей/операторов).
// Строго: {type:'deal'} вместо objectTypeKey раньше проглатывалось, и вместо
// отбора по типу приходила выдача целиком — 56 427 записей всех типов, причём
// с кодом 200. Опечатка в имени поля не должна выглядеть как успешный запрос.
export const taskViewScopeFields = {
  taskScope: z.enum(['mine', 'all', 'user', 'created', 'watching']).optional(),
  taskUserId: z.number().int().positive().optional(),
};

export const recordSearchSchema = z.object({
  ...taskViewScopeFields,
  objectTypeKey: z.string().optional(),
  filter: z.unknown().optional(),
  sort: z.unknown().optional(),
  page: z.number().int().positive().max(10000).optional(),
  limit: z.number().int().positive().max(200).optional(),
  /*
   * Считать ли общее число подходящих записей (по умолчанию да). Догрузка
   * страниц списка ставит false: цифра нужна один раз, а count(*) — полный
   * проход по набору на КАЖДУЮ из десяти страниц. false — meta.total = null.
   */
  withTotal: z.boolean().optional(),
}).strict();
export type RecordSearch = z.infer<typeof recordSearchSchema>;

// Счётчики папок: тот же Filter DSL, но набором корзин за один запрос.
// Ключ корзины — имя папки на клиенте; в SQL оно не попадает (см. records.ts).
export const recordCountsSchema = z.object({
  ...taskViewScopeFields,
  objectTypeKey: z.string().optional(),
  filter: z.unknown().optional(),
  buckets: z.record(z.string(), z.unknown()),
});
export type RecordCounts = z.infer<typeof recordCountsSchema>;

// Импорт записей из CSV.
export const recordImportSchema = z.object({
  objectTypeKey: z.string().min(1),
  csv: z.string().min(1).max(5_000_000),
  dryRun: z.boolean().optional(),
});

// Документы: шаблоны + генерация.
export const documentTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  objectTypeKey: z.string().min(1).nullable().optional(),
  body: z.string().max(100000).optional(),
  format: z.enum(['text', 'markdown', 'html']).optional(),
});
export const documentTemplatePatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  objectTypeKey: z.string().min(1).nullable().optional(),
  body: z.string().max(100000).optional(),
  format: z.enum(['text', 'markdown', 'html']).optional(),
  isActive: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'Нужно хотя бы одно поле' });
export const documentGenerateSchema = z.object({ templateId: z.number().int().positive() });

// Связь записей (зависимости/блокировки/связи/дубль) — для Gantt и карточки.
export const recordLinkSchema = z.object({
  toId: z.number().int().positive(),
  kind: z.enum(['rel', 'depends', 'blocks', 'duplicate']),
});
export type RecordLinkInput = z.infer<typeof recordLinkSchema>;

// Move-It = Change-It: перемещение записи в другой тип объекта (смена классификации).
export const recordMoveSchema = z.object({
  targetTypeKey: z.string().min(1),
  statusKey: z.string().min(1).optional(),
});
export type RecordMove = z.infer<typeof recordMoveSchema>;

/*
 * Пакетные операции над записями (частичный успех — результат по каждому).
 *
 * Пустое тело и неизвестные ключи отвергаем: `POST /api/records/batch {}`
 * отвечал 200 «сделано», хотя не делал ничего, а опечатка в имени операции
 * молча превращалась в такой же пустой успех.
 */
export const recordBatchSchema = z.object({
  silent: z.boolean().optional(),
  create: z.array(recordCreateSchema).max(100).optional(),
  update: z.array(z.object({ id: z.number().int().positive(), patch: recordUpdateSchema })).max(100).optional(),
  status: z.array(z.object({
    id: z.number().int().positive(),
    statusKey: z.string().min(1),
    // closeChildren — согласие закрыть и открытые подзадачи строки (жучок №226).
    closeChildren: z.boolean().optional(),
    /**
     * Подзадачу закрывают вместе с этим родителем (каскад при закрытии родителя):
     * в её ленте остаётся «закрыта вместе с #родитель» (GitLab #116).
     */
    cascadeFrom: z.number().int().positive().optional(),
    returnReason: taskReturnReasonSchema.optional(),
    returnNote: z.string().max(MAX_RETURN_NOTE_LEN).optional(),
  })).max(100).optional(),
  delete: z.array(z.number().int().positive()).max(100).optional(),
  /** Поставить «На удаление» — у кого нет права удалять тип (жучки №163, №172). */
  requestDelete: z.array(z.number().int().positive()).max(100).optional(),
}).strict().refine(
  (b) => !!(b.create?.length || b.update?.length || b.status?.length || b.delete?.length || b.requestDelete?.length),
  { message: 'Пустой пакет: укажите create, update, status, delete или requestDelete' },
);
export type RecordBatch = z.infer<typeof recordBatchSchema>;

export const fieldCreateSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  type: z.string().min(1),
  options: z.record(z.string(), z.unknown()).default({}),
  setName: z.string().default('Общий')
});
export type FieldCreate = z.infer<typeof fieldCreateSchema>;
