import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  mailBatchIdsSchema,
  mailCategoryIdsSchema,
  mailConvertAssigneeIdsSchema,
  mailRecordAttachmentIdsSchema,
} from '../security/bounded-array.js';
import { MAIL_BRAND_KEYS, t } from '@avateam/shared';
import {
  listFolders, listMessages, getMessage, sendMessage, saveDraft,
  markRead, setStar, moveTo, removeMessage,
  getMailSettings, saveMailSettings,
  listThreads, getThread, batchAction, resolveScope, accountStats, categoryUnread, attachmentForViewer,
  type MailScopeInput,
  listLabels, createLabel, updateLabel, deleteLabel, assignLabel,
  suggestContacts,
  type MailFolderKey,
  retrySend, stopSend, markFolderRead, ownMailboxId, SIGNATURE_MAX_LEN,
} from './model.js';
import { addDraftAttachment, removeDraftAttachment } from './compose-attachments.js';
import { MAIL_ATTACHMENT_MAX_BYTES } from './attachment-limits.js';
import { convertMessage } from './convert.js';
import { listPeople, personFeed } from './people.js';
import { addThreadNote, listThreadNotes, removeThreadNote, threadKeySchema, threadNoteInputSchema } from './thread-notes.js';
import { NEXT_STEP_LOOKUP_MAX, openNextSteps } from './next-steps.js';
import {
  listExternalAccounts, createExternalAccount, updateExternalAccount,
  deleteExternalAccount, testExternalAccount,
} from './external-accounts.js';
import {
  listImapAccounts, createImapAccount, updateImapAccount,
  deleteImapAccount, syncRowOf, saveSyncResult,
} from './imap-accounts.js';
import { syncAccountLocked, MailboxBusyError, verifyImap, discoverImapFolders } from './imap-ingest.js';
import {
  listMailboxes, createMailbox, updateMailbox, deleteMailbox, testMailbox,
} from './mail-account.js';
import { buildAuthUrl, providerConfigured, type OAuthProviderKey } from './mail-oauth.js';
import { accountId } from '../metamodel.js';
import { userTimezone } from '../user-timezone.js';
import { decodeHtmlEntities } from '../html-entities.js';
import { parseMeetingFromEmail, mergeIcs, type MeetingInfo } from './meeting-parse.js';
import { parseVEvents, type ParsedEvent } from '../calendar/ical.js';
import { readStored } from '../files/storage.js';
import { safeDownloadMime, sanitizeUploadedAttachmentMime } from '../files/attachment-mime.js';
import { cleanFilename } from '../files/record-attachments.js';
import { pool } from '../db.js';
import { createMeeting } from '../calendar/model.js';
import { acceptCalendarSuggestion } from '../calendar/suggestions.js';
import { parseMailFilter, parseListCursor } from './mail-query-filter.js';
import { listRules, getRule, createRule, updateRule, deleteRule, applyRule } from './rules.js';
import { ruleSchema } from './rule-schema.js';
import { setMessagesCategory } from './classify.js';
import {
  listMailFilters, createMailFilter, updateMailFilter, deleteMailFilter, filterInputSchema,
} from './saved-filters.js';
import { viewerOf } from '../auth/middleware.js';
import { setMailboxTeamFeed } from './team-feed.js';
import { clientIp } from '../security/login-guard.js';
import { assertMailRecord } from './record-mail.js';
import { mailboxMirrorRouter } from './mailbox-mirror-routes.js';
import { contactsByAddress, contactFromAddress } from './mail-contacts.js';

/**
 * HTTP-поверхность модуля «Почта». Монтируется в server.ts через
 * `app.use('/api', emailRouter)` ПОД гейтом requireAuth (viewer берётся из req.auth).
 */
export const emailRouter: express.Router = express.Router();
emailRouter.use(mailboxMirrorRouter);

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };


/** Положительный целый id из адреса; иначе — «не найдено», а не ошибка базы. */
function positiveId(raw: string | undefined): number | null {
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// Папки (для валидации query.folder). 'starred' — виртуальная, но допустима в чтении.
const FOLDER_KEYS: readonly MailFolderKey[] = ['inbox', 'sent', 'drafts', 'starred', 'archive', 'trash', 'outbox', 'spam'];
// Папки-назначения для move ('starred' запрещена — её отбрасывает и model.moveTo).
const MOVE_FOLDER_KEYS = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'spam'] as const;

/*
 * Папка из запроса: неизвестное имя — ошибка, а не «покажем входящие».
 *
 * `?folder=nope` молча отдавал «Входящие»: клиент считал, что видит запрошенную
 * папку, и расхождение списка со счётчиком объяснить было нечем.
 */
function parseFolder(raw: unknown): MailFolderKey {
  if (raw === undefined || raw === null || raw === '') return 'inbox';
  const v = String(raw);
  if (!(FOLDER_KEYS as readonly string[]).includes(v)) {
    throw Object.assign(
      new Error(t('Неизвестная папка: {v0}. Доступные: {v1}', { v0: v, v1: FOLDER_KEYS.join(', ') })),
      { status: 400 }
    );
  }
  return v as MailFolderKey;
}

// ─── Схемы валидации ──────────────────────────────────────────────────────────

const sendSchema = z.object({
  to: z.string().min(1),
  cc: z.string().optional(),
  bcc: z.string().optional(),
  subject: z.string(),
  text: z.string(),
  html: z.string().max(100_000).optional(),
  inReplyTo: z.number().int().positive().nullable().optional(),
  draftId: z.number().int().positive().nullable().optional(),
  accountId: z.number().int().positive().nullable().optional(), // ящик-отправитель
  forwardOf: z.number().int().positive().nullable().optional(),  // пересылка: чьи вложения взять
  // Письмо из окна записи (GitLab #127): в её ленту и с её файлами.
  recordId: z.number().int().positive().nullable().optional(),
  recordAttachmentIds: mailRecordAttachmentIdsSchema,
  // Фирменное оформление письма (шапка с логотипом и подвал); null — без него.
  brand: z.enum(MAIL_BRAND_KEYS).nullable().optional(),
});

// Черновик может быть ещё без адресата: файл прикладывают и пересылку
// открывают раньше, чем вписывают «Кому». С обязательным to черновик для
// вложений не создавался бы вовсе.
// Привязка к записи и её файлы — только у отправки: черновик их не хранит.
const draftSchema = sendSchema.omit({ recordId: true, recordAttachmentIds: true }).extend({ to: z.string() });

// Добавление встречи в календарь: всё необязательно — если письмо распозналось,
// значения берутся из него, а пользователь может поправить.
const meetingAddSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  startAt: z.string().datetime().optional(),
  durationMinutes: z.number().int().min(5).max(24 * 60).optional(),
});

const readSchema = z.object({ read: z.boolean() });
const starSchema = z.object({ starred: z.boolean() });
const moveSchema = z.object({ folder: z.enum(MOVE_FOLDER_KEYS) });

// Массовые действия над выборкой писем (folder обязателен только для 'move' —
// проверку соответствия валидирует model.batchAction).
const BATCH_ACTIONS = ['read', 'unread', 'star', 'unstar', 'archive', 'trash', 'move'] as const;
const batchSchema = z.object({
  ids: mailBatchIdsSchema,
  action: z.enum(BATCH_ACTIONS),
  folder: z.enum(MOVE_FOLDER_KEYS).optional(),
});

// Метки/ярлыки: имя (непустое после trim) + hex-цвет #rrggbb.
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const labelCreateSchema = z.object({
  name: z.string().min(1).max(100),
  color: z.string().regex(COLOR_RE).optional(),
});
const labelPatchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  color: z.string().regex(COLOR_RE).optional(),
}).refine((v) => v.name !== undefined || v.color !== undefined, {
  message: 'Нужно указать name и/или color',
});

// Назначение/снятие метки письму.
const assignLabelSchema = z.object({
  labelId: z.number().int().positive(),
  on: z.boolean(),
});

// Настройки ящика (глубокие, как Gmail/Outlook): адрес read-only; PUT — частичный
// патч (все поля optional, мёрж с текущими в model.saveMailSettings). enum/числа
// валидируются здесь; финальная нормализация (clamp, trim, лимиты) — в model.ts.
const settingsSchema = z.object({
  displayName: z.string().max(200).optional(),
  signature: z.string().max(SIGNATURE_MAX_LEN).optional(),
  density: z.enum(['comfortable', 'compact']).optional(),
  readingPane: z.enum(['right', 'bottom', 'off']).optional(),
  threadView: z.boolean().optional(),
  markReadOnOpen: z.boolean().optional(),
  defaultSort: z.enum(['date_desc', 'date_asc', 'sender', 'subject', 'unread_first']).optional(),
  previewLines: z.number().int().min(1).max(3).optional(),
  undoSendSeconds: z.number().int().min(0).max(60).optional(),
  quoteOnReply: z.boolean().optional(),
  sendShortcut: z.enum(['enter', 'mod_enter', 'none']).optional(),
  requestReadReceipt: z.boolean().optional(),
  autoReplyEnabled: z.boolean().optional(),
  autoReplyFrom: z.string().max(320).nullable().optional(),
  autoReplyTo: z.string().max(320).nullable().optional(),
  autoReplySubject: z.string().max(200).optional(),
  autoReplyText: z.string().max(4000).optional(),
  notifyNewMail: z.boolean().optional(),
  onlyConversations: z.boolean().optional(),
  defaultBrand: z.enum(MAIL_BRAND_KEYS).nullable().optional(),
});

// Конвертация письма в задачу/сделку/договор: контакт + опц. юрлицо + запись.
const convertSchema = z.object({
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/).optional(),
  target: z.enum(['task', 'dev_task', 'lead', 'deal', 'contract', 'ticket']),
  title: z.string(),
  contactName: z.string(),
  // Адрес проверяет convertMessage: без контакта (withContact=false) он не нужен.
  contactEmail: z.string().max(320).optional(),
  withContact: z.boolean().optional(),
  companyName: z.string().nullable().optional(),
  amount: z.number().nullable().optional(),
  nextAction: z.string().trim().max(2000).optional(),
  number: z.string().nullable().optional(),
  copyAttachments: z.boolean().optional(),
  // Для задачи исполнитель и срок обязательны по правилам работы (см. records.ts).
  // Здесь они необязательны в схеме, потому что для сделки, договора и dev_task не нужны;
  // недостающее подставляет convertMessage.
  assigneeIds: mailConvertAssigneeIdsSchema,
  dueAt: z.string().optional(),
  projectId: z.number().int().positive().nullable().optional(),
  nextStep: z.boolean().optional(),
});

// Выбранный почтовый ящик из query (?account=<id>): фильтр списка и счётчиков.
// Пусто/«all» — все подключённые ящики; «unassigned» — письма без ящика
// (внутренние и историческое наполнение), иначе они были бы недостижимы.
function parseImapAccount(raw: unknown): MailScopeInput {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v || v === 'all') return null;
  if (v === 'unassigned') return 'unassigned';
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// ─── Маршруты ─────────────────────────────────────────────────────────────────

emailRouter.get('/mail/folders', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const scope = await resolveScope(viewer, parseImapAccount(req.query.account));
  res.json(await listFolders(viewer, scope));
}));

// Непрочитанные по полкам (категориям) внутри «Входящих».
emailRouter.get('/mail/category-counts', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const scope = await resolveScope(viewer, parseImapAccount(req.query.account));
  res.json(await categoryUnread(viewer, scope));
}));

// Скачать вложение письма (только из своего ящика). Содержимое лежит в файловом
// хранилище по storage_key; отдаём как вложение с корректным именем.
emailRouter.get('/mail/attachments/:id/download', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) { res.status(404).json({ error: t('Вложение не найдено') }); return; }
  const att = await attachmentForViewer(viewerOf(req), id);
  if (!att) { res.status(404).json({ error: t('Вложение не найдено') }); return; }
  let buf: Buffer;
  try {
    buf = await readStored(att.storageKey);
  } catch {
    res.status(410).json({ error: t('Содержимое вложения недоступно') });
    return;
  }
  res.setHeader('Content-Type', safeDownloadMime(att.mimeType));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // filename* по RFC 5987 — кириллица в имени иначе ломает заголовок.
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(cleanFilename(att.filename))}`);
  res.send(buf);
}));

// Сколько писем и непрочитанных в каждом подключённом ящике — для переключателя.
emailRouter.get('/mail/account-stats', wrap(async (req, res) => {
  res.json(await accountStats(viewerOf(req)));
}));

emailRouter.get('/mail/settings', wrap(async (req, res) => {
  res.json(await getMailSettings(viewerOf(req)));
}));

emailRouter.put('/mail/settings', wrap(async (req, res) => {
  const input = settingsSchema.parse(req.body);
  res.json(await saveMailSettings(viewerOf(req), input));
}));

emailRouter.get('/mail/messages', wrap(async (req, res) => {
  const folder = parseFolder(req.query.folder);
  const q = req.query.q ? String(req.query.q) : undefined;
  const viewer = viewerOf(req);
  const scope = await resolveScope(viewer, parseImapAccount(req.query.account));
  const filter = parseMailFilter(req.query as Record<string, unknown>);
  const cursor = parseListCursor(req.query as Record<string, unknown>, 'message');
  res.json(await listMessages(viewer, folder, q, scope, filter, cursor));
}));

// Треды папки (цепочки переписки) с опциональным поиском q.
emailRouter.get('/mail/threads', wrap(async (req, res) => {
  const folder = parseFolder(req.query.folder);
  const q = req.query.q ? String(req.query.q) : undefined;
  const viewer = viewerOf(req);
  const scope = await resolveScope(viewer, parseImapAccount(req.query.account));
  // Условия сохранённого фильтра применяем в запросе: список отдаёт ветки
  // страницами по 100, и отбор в браузере искал бы только внутри страницы.
  const filter = parseMailFilter(req.query as Record<string, unknown>);
  // Страница — до 100 веток; дальше — «Показать ещё» с курсором (M11).
  const cursor = parseListCursor(req.query as Record<string, unknown>, 'thread');
  res.json(await listThreads(viewer, folder, q, scope, filter, cursor));
}));

// ─── Правила раскладки писем по полкам ────────────────────────────────────────
// Правило человека сильнее встроенных признаков: сказал «письма отсюда — в
// уведомления», значит так, независимо от того, что подсказывает разбор.

// Схема — в rule-schema.ts: те же условия и действия, что принимает MCP.

// Разовый перенос писем на полку — без правила: человек двигает именно эти
// письма, а не всё от отправителя.
const categorySchema = z.object({
  ids: mailCategoryIdsSchema,
  category: z.enum(['social', 'newsletter', 'service', 'personal']).nullable(),
});

emailRouter.post('/mail/messages/category', wrap(async (req, res) => {
  const { ids, category } = categorySchema.parse(req.body);
  const moved = await setMessagesCategory(req.auth!.userId, ids, category);
  res.json({ moved });
}));

emailRouter.get('/mail/rules', wrap(async (req, res) => {
  res.json(await listRules(req.auth!.userId));
}));

/**
 * Область применения правила к уже полученным письмам: правило одного ящика
 * всегда ограничено своим imapAccountId и не может расширяться на другие ящики (#471).
 */
async function resolveRuleApplyScope(
  viewer: ReturnType<typeof viewerOf>,
  ruleAccountId: number | null | undefined,
  existingAccount: MailScopeInput | undefined,
  applyToExisting: boolean,
) {
  if (applyToExisting && ruleAccountId != null && existingAccount != null && existingAccount !== ruleAccountId) {
    throw Object.assign(
      new Error(t('Правило привязано к конкретному ящику и не может применяться к другому ящику')),
      { status: 400 },
    );
  }
  const targetAccount: MailScopeInput = ruleAccountId != null
    ? ruleAccountId
    : (existingAccount ?? null);
  const scope = await resolveScope(viewer, targetAccount);
  // resolveScope falls back to all for read queries; a write must never broaden.
  if (targetAccount != null && scope.kind === 'all') {
    throw Object.assign(new Error(t('Почтовый ящик не найден')), { status: 404 });
  }
  return scope;
}

emailRouter.post('/mail/rules', wrap(async (req, res) => {
  const input = ruleSchema.parse(req.body);
  const scope = await resolveRuleApplyScope(viewerOf(req), input.imapAccountId, input.existingAccount, input.applyToExisting);
  const rule = await createRule(req.auth!.userId, input);
  // Заводя правило, человек ждёт, что разберётся и накопившееся, а не только
  // будущее: иначе полка остаётся замусоренной, и правило кажется нерабочим.
  const moved = input.applyToExisting ? await applyRule(req.auth!.userId, rule, { scope, folder: input.existingFolder, overrideManual: input.overrideManual }) : 0;
  res.status(201).json({ rule, moved });
}));

emailRouter.patch('/mail/rules/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) {
    res.status(404).json({ error: t('Правило не найдено') });
    return;
  }
  const input = ruleSchema.parse(req.body);
  let effectiveAccountId = input.imapAccountId;
  if (effectiveAccountId === undefined && input.applyToExisting) {
    const current = await getRule(req.auth!.userId, id);
    if (!current) {
      res.status(404).json({ error: t('Правило не найдено') });
      return;
    }
    effectiveAccountId = current.imapAccountId ?? null;
  }
  const scope = await resolveRuleApplyScope(viewerOf(req), effectiveAccountId, input.existingAccount, input.applyToExisting);
  const rule = await updateRule(req.auth!.userId, id, input);
  if (!rule) {
    res.status(404).json({ error: t('Правило не найдено') });
    return;
  }
  const moved = input.applyToExisting ? await applyRule(req.auth!.userId, rule, { scope, folder: input.existingFolder, overrideManual: input.overrideManual }) : 0;
  res.json({ rule, moved });
}));

emailRouter.delete('/mail/rules/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) {
    res.status(404).json({ error: t('Правило не найдено') });
    return;
  }
  const ok = await deleteRule(req.auth!.userId, id);
  if (!ok) {
    res.status(404).json({ error: t('Правило не найдено') });
    return;
  }
  res.json({ ok: true });
}));

// ─── Сохранённые фильтры почты ────────────────────────────────────────────────

/**
 * Номер фильтра из адреса. Нечисловой сегмент — это «нет такого фильтра», а не
 * ошибка базы: иначе Postgres падал бы на приведении типа и отдавал наружу свой
 * текст ошибки с кодом 500.
 */
function filterIdOf(raw: string | undefined): number | null {
  return positiveId(raw);
}
// Именованный набор условий отбора. Фильтры личные: чужой не отдаём и не меняем.

emailRouter.get('/mail/filters', wrap(async (req, res) => {
  res.json(await listMailFilters(req.auth!.userId));
}));

emailRouter.post('/mail/filters', wrap(async (req, res) => {
  const input = filterInputSchema.parse(req.body);
  res.status(201).json(await createMailFilter(req.auth!.userId, input));
}));

emailRouter.patch('/mail/filters/:id', wrap(async (req, res) => {
  const id = filterIdOf(req.params.id);
  if (id == null) {
    res.status(404).json({ error: t('Фильтр не найден') });
    return;
  }
  const input = filterInputSchema.parse(req.body);
  const updated = await updateMailFilter(req.auth!.userId, id, input);
  if (!updated) {
    res.status(404).json({ error: t('Фильтр не найден') });
    return;
  }
  res.json(updated);
}));

emailRouter.delete('/mail/filters/:id', wrap(async (req, res) => {
  const id = filterIdOf(req.params.id);
  if (id == null) {
    res.status(404).json({ error: t('Фильтр не найден') });
    return;
  }
  const ok = await deleteMailFilter(req.auth!.userId, id);
  if (!ok) {
    res.status(404).json({ error: t('Фильтр не найден') });
    return;
  }
  res.json({ ok: true });
}));

// Встреча, распознанная в письме: ссылка на конференцию, номер, ПИН, время.
// null — признаков встречи в письме нет.
emailRouter.get('/mail/messages/:id/meeting', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const msg = await getMessage(viewer, id);
  if (!msg) return res.status(404).json({ error: t('Письмо не найдено') });

  const meeting = await meetingOf(msg, viewer.userId);

  /**
   * Рассылки и уведомления соцсетей полны ссылок на вебинары и трансляции, из-за
   * чего над письмом LinkedIn всплывала карточка «Видеовстреча — времени в
   * письме нет». Приглашение на встречу без времени — это не приглашение;
   * показываем карточку, только если время удалось распознать либо письмо
   * пришло от живого человека, а не с полки соцсетей и рассылок.
   */
  if (meeting && !meeting.startAt) {
    const row = (await pool.query(
      'SELECT category FROM email_messages WHERE id=$1', [id]
    )).rows[0] as { category: string | null } | undefined;
    const bulk = row?.category === 'social' || row?.category === 'newsletter';
    if (bulk) return res.json(null);
  }

  res.json(meeting);
}));

// Добавить распознанную встречу в календарь. Реквизиты подключения кладём в
// описание места — иначе к началу встречи их придётся искать в почте заново.
emailRouter.post('/mail/messages/:id/meeting', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const input = meetingAddSchema.parse(req.body);
  const msg = await getMessage(viewer, id);
  if (!msg) return res.status(404).json({ error: t('Письмо не найдено') });

  const info = await meetingOf(msg, viewer.userId);
  const startAt = input.startAt ?? info?.startAt ?? null;
  if (!startAt) {
    return res.status(400).json({ error: t('В письме нет времени встречи — укажите его вручную') });
  }
  const durationMin = input.durationMinutes ?? 60;
  const endAt = new Date(new Date(startAt).getTime() + durationMin * 60_000).toISOString();

  // У календаря свой тип роли — берём её из сессии напрямую, а не из MailViewer.
  const meetingInput = {
    title: input.title ?? info?.title ?? t('Встреча'),
    startAt,
    endAt,
    allDay: false,
    location: joinDetails(info),
  };
  // Карточка письма и входящие календаря принимают одно приглашение: повтор
  // возвращает ту же встречу, а предложение исчезает в обоих местах.
  const event = msg.direction === 'in' && (msg.folder === 'inbox' || msg.folder === 'archive')
    ? await acceptCalendarSuggestion(viewerOf(req), `mail:${msg.id}`, meetingInput)
    : await createMeeting(viewerOf(req), meetingInput);
  res.status(201).json(event);
}));

/**
 * Распознать встречу в письме. Если к письму приложено настоящее приглашение
 * .ics — берём время и название оттуда: они заданы отправителем явно, а не
 * угаданы по тексту.
 */
async function meetingOf(
  msg: { id: number; subject: string; bodyText: string; bodyHtml: string | null; date: string },
  userId: number,
): Promise<MeetingInfo | null> {
  const text = `${msg.bodyText}\n${htmlLinks(msg.bodyHtml)}`;
  const timeZone = await userTimezone(userId);
  const fromText = parseMeetingFromEmail({ subject: msg.subject, text, sentAt: msg.date, timeZone });
  const ics = await icsEventOf(msg.id, timeZone);
  return ics ? mergeIcs(fromText, ics) : fromText;
}

/** Событие из вложения-приглашения письма (первое подходящее). */
async function icsEventOf(messageId: number, timeZone: string): Promise<ParsedEvent | null> {
  const row = (await pool.query(
    `SELECT storage_key AS "storageKey" FROM email_attachments
      WHERE message_id=$1 AND storage_key IS NOT NULL
        AND (lower(filename) LIKE '%.ics' OR mime_type ILIKE 'text/calendar%')
      ORDER BY id LIMIT 1`,
    [messageId]
  )).rows[0] as { storageKey: string } | undefined;
  if (!row) return null;
  try {
    const text = (await readStored(row.storageKey)).toString('utf8');
    return parseVEvents(text, timeZone)[0] ?? null;
  } catch {
    // Битое или недоступное вложение — просто остаёмся на разборе текста.
    return null;
  }
}

/** Ссылки из HTML-тела: в письмах адрес конференции часто только в href. */
function htmlLinks(html: string | null): string {
  if (!html) return '';
  return [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map((m) => decodeHtmlEntities(m[1]!)).join('\n');
}

/** Реквизиты подключения одной строкой — их кладём в место проведения. */
function joinDetails(info: MeetingInfo | null): string | null {
  if (!info) return null;
  const parts = [info.joinUrl, info.platformName];
  if (info.conferenceId) parts.push(t('конференция {id}', { id: info.conferenceId }));
  if (info.pin) parts.push(t('ПИН {pin}', { pin: info.pin }));
  if (info.password) parts.push(t('пароль {password}', { password: info.password }));
  if (info.phone) parts.push(t('тел. {phone}', { phone: info.phone }));
  const line = parts.filter(Boolean).join(' · ');
  return line || null;
}

// Все письма ветки в хронологическом порядке (детали). threadId — строковый ключ.
emailRouter.get('/mail/threads/:threadId', wrap(async (req, res) => {
  res.json(await getThread(viewerOf(req), String(req.params.threadId)));
}));

// Автодополнение адресов получателя по подстроке q.
emailRouter.get('/mail/contacts', wrap(async (req, res) => {
  const q = req.query.q ? String(req.query.q) : '';
  res.json(await suggestContacts(viewerOf(req), q));
}));

const contactAddressSchema = z.string().trim().toLowerCase().max(254).email();
emailRouter.get('/mail/contact-by-address', wrap(async (req,res) => {
  res.json(await contactsByAddress(viewerOf(req),contactAddressSchema.parse(req.query.email)));
}));
emailRouter.post('/mail/contact-from-address', wrap(async (req,res) => {
  const input = z.object({ email:contactAddressSchema,name:z.string().trim().min(1).max(200) }).parse(req.body);
  const result = await contactFromAddress(viewerOf(req),input);
  res.status(result.created ? 201 : 200).json(result);
}));

// Массовые действия над выборкой писем (read/unread/star/unstar/archive/trash/move).
// Пометить прочитанной всю папку (весь объём, не только загруженную сотню).
emailRouter.post('/mail/folders/:folder/read-all', wrap(async (req, res) => {
  const folder = parseFolder(req.params.folder);
  const viewer = viewerOf(req);
  const scope = await resolveScope(viewer, parseImapAccount(req.query.account));
  res.json(await markFolderRead(viewer, folder, scope));
}));

// Разобрать письма по полкам заново (кроме ручных отметок) — кнопка в настройках
// ящиков и автозапуск после первичной синхронизации нового ящика.
// Только свои ящики: кнопка одного человека не трогает почту коллег (M6).
emailRouter.post('/mail/reclassify', wrap(async (req, res) => {
  const { reclassifyAll } = await import('./classify.js');
  res.json(await reclassifyAll(req.auth!.userId));
}));

// «Отправить сейчас» для письма из «Исходящих» (ручной перезапуск ретраев).
emailRouter.post('/mail/messages/:id/retry', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  res.json(await retrySend(viewerOf(req), id));
}));

// «Остановить»: письмо из «Исходящих» обратно в «Черновики», пока не ушло.
emailRouter.post('/mail/messages/:id/stop', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  res.json(await stopSend(viewerOf(req), id));
}));

emailRouter.post('/mail/batch', wrap(async (req, res) => {
  const { ids, action, folder } = batchSchema.parse(req.body);
  res.json(await batchAction(viewerOf(req), ids, action, folder));
}));

// Метки/ярлыки (личные, скоуп account+user).
emailRouter.get('/mail/labels', wrap(async (req, res) => {
  res.json(await listLabels(viewerOf(req)));
}));

emailRouter.post('/mail/labels', wrap(async (req, res) => {
  const { name, color } = labelCreateSchema.parse(req.body);
  res.status(201).json(await createLabel(viewerOf(req), name, color));
}));

emailRouter.patch('/mail/labels/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Метка не найдена') });
  const patch = labelPatchSchema.parse(req.body);
  res.json(await updateLabel(viewerOf(req), id, patch));
}));

emailRouter.delete('/mail/labels/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Метка не найдена') });
  res.json(await deleteLabel(viewerOf(req), id));
}));

// Назначить/снять метку конкретному письму.
emailRouter.post('/mail/messages/:id/label', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const { labelId, on } = assignLabelSchema.parse(req.body);
  res.json(await assignLabel(viewerOf(req), id, labelId, on));
}));

emailRouter.get('/mail/messages/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const message = await getMessage(viewerOf(req), id);
  if (!message) return res.status(404).json({ error: t('Письмо не найдено') });
  res.json(message);
}));

emailRouter.post('/mail/send', wrap(async (req, res) => {
  const input = sendSchema.parse(req.body);
  const viewer = viewerOf(req);
  if (input.recordAttachmentIds?.length && !input.recordId) {
    res.status(400).json({ error: t('Файлы записи прикладываются только к письму из её окна') }); return;
  }
  if (input.recordId) await assertMailRecord(viewer, input.recordId);
  // Письмо написал человек — ждёт в «Исходящих» его задержку отправки.
  res.status(201).json(await sendMessage(viewer, input, { hold: true }));
}));

emailRouter.post('/mail/drafts', wrap(async (req, res) => {
  const input = draftSchema.parse(req.body);
  res.json(await saveDraft(viewerOf(req), input));
}));

// Файл к черновику письма («Прикрепить файл» в окне письма). Тело — сырые
// байты, как у вложений записи: один файл, multipart не нужен. Предел запроса
// чуть больше предела файла, чтобы слишком большой файл получил понятный 413
// из checkAttachmentLimits, а не обрыв парсера.
emailRouter.post(
  '/mail/drafts/:id/attachments',
  express.raw({ type: '*/*', limit: MAIL_ATTACHMENT_MAX_BYTES + 1024 * 1024 }),
  wrap(async (req, res) => {
    const draftId = positiveId(req.params.id);
    if (draftId == null) { res.status(404).json({ error: t('Черновик не найден') }); return; }
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body) || body.length === 0) { res.status(400).json({ error: t('Пустой файл') }); return; }
    const name = typeof req.query.name === 'string' ? req.query.name : t('файл');
    const rawMime = typeof req.headers['x-file-type'] === 'string' ? req.headers['x-file-type'] : null;
    const mime = sanitizeUploadedAttachmentMime(rawMime, body);
    const mailboxId = await ownMailboxId(viewerOf(req));
    res.status(201).json(await addDraftAttachment(mailboxId, draftId, { name, mimeType: mime, content: body }));
  })
);

emailRouter.delete('/mail/drafts/:id/attachments/:attachmentId', wrap(async (req, res) => {
  const draftId = positiveId(req.params.id);
  const attachmentId = positiveId(req.params.attachmentId);
  if (draftId == null || attachmentId == null) { res.status(404).json({ error: t('Вложение не найдено') }); return; }
  await removeDraftAttachment(await ownMailboxId(viewerOf(req)), draftId, attachmentId);
  res.json({ ok: true });
}));

// Заметки команды в переписке (GitLab #178): клиенту не уходят, видны коллегам.
emailRouter.get('/mail/thread-notes', wrap(async (req, res) => {
  res.json(await listThreadNotes(viewerOf(req), threadKeySchema.parse(req.query.threadKey)));
}));
emailRouter.post('/mail/thread-notes', wrap(async (req, res) => {
  res.status(201).json(await addThreadNote(viewerOf(req), threadNoteInputSchema.parse(req.body)));
}));
emailRouter.delete('/mail/thread-notes/:id', wrap(async (req, res) => {
  await removeThreadNote(viewerOf(req), z.coerce.number().int().positive().safe().parse(req.params.id));
  res.json({ ok: true });
}));

// Вид «Люди» (GitLab #176): собеседники и вся переписка с одним из них одной лентой.
emailRouter.get('/mail/people', wrap(async (req, res) => {
  res.json(await listPeople(viewerOf(req)));
}));
emailRouter.get('/mail/people/feed', wrap(async (req, res) => {
  const feed = await personFeed(viewerOf(req), String(req.query.key ?? ''));
  if (!feed) return res.status(400).json({ error: t('Собеседник не указан') });
  res.json(feed);
}));

// Открытые «следующие шаги» по письмам своего ящика — отметка «ждёт» в ветке и списке.
emailRouter.post('/mail/next-steps/lookup', wrap(async (req, res) => {
  const { messageIds } = z.object({
    messageIds: z.array(z.number().int().positive().safe()).max(NEXT_STEP_LOOKUP_MAX),
  }).parse(req.body);
  res.json(await openNextSteps(viewerOf(req), messageIds));
}));

emailRouter.post('/mail/messages/:id/convert', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const input = convertSchema.parse(req.body);
  res.status(201).json(await convertMessage(viewerOf(req), id, input));
}));

emailRouter.post('/mail/messages/:id/read', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const { read } = readSchema.parse(req.body);
  res.json(await markRead(viewerOf(req), id, read));
}));

emailRouter.post('/mail/messages/:id/star', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const { starred } = starSchema.parse(req.body);
  res.json(await setStar(viewerOf(req), id, starred));
}));

emailRouter.post('/mail/messages/:id/move', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  const { folder } = moveSchema.parse(req.body);
  res.json(await moveTo(viewerOf(req), id, folder));
}));

emailRouter.delete('/mail/messages/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Письмо не найдено') });
  res.json(await removeMessage(viewerOf(req), id));
}));

// ─── Внешние адреса сотрудников (отправка через свой SMTP) ────────────────────

const extAccountSchema = z.object({
  fromName: z.string().max(200).optional(),
  fromEmail: z.string().email().max(320),
  smtpHost: z.string().min(1).max(255),
  smtpPort: z.coerce.number().int().min(1).max(65535).optional(),
  smtpUser: z.string().max(320).optional(),
  smtpPass: z.string().max(1000).optional(),
  useSsl: z.boolean().optional(),
  useTls: z.boolean().optional(),
  replyToSelf: z.boolean().optional(),
  saveToSent: z.boolean().optional(),
  isDefault: z.boolean().optional(),
  signature: z.string().max(5000).optional(),
});

emailRouter.get('/mail/external-accounts', wrap(async (req, res) => {
  res.json(await listExternalAccounts(viewerOf(req)));
}));

emailRouter.post('/mail/external-accounts', wrap(async (req, res) => {
  res.status(201).json(await createExternalAccount(viewerOf(req), extAccountSchema.parse(req.body)));
}));

emailRouter.patch('/mail/external-accounts/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Адрес не найден') });
  res.json(await updateExternalAccount(viewerOf(req), id, extAccountSchema.parse(req.body)));
}));

emailRouter.delete('/mail/external-accounts/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Адрес не найден') });
  res.json(await deleteExternalAccount(viewerOf(req), id));
}));

// Проверка SMTP-соединения. Можно передать id существующего адреса — тогда при
// пустом пароле используется сохранённый.
emailRouter.post('/mail/external-accounts/test', wrap(async (req, res) => {
  const body = extAccountSchema.parse(req.body);
  const rawId = (req.body as { id?: unknown })?.id;
  const id = typeof rawId === 'number' ? rawId : undefined;
  res.json(await testExternalAccount(viewerOf(req), body, id));
}));

// ─── IMAP-ящики: приём входящей почты ─────────────────────────────────────────
const imapAccountSchema = z.object({
  imapHost: z.string().min(1).max(255),
  imapPort: z.number().int().min(1).max(65535).optional(),
  imapUser: z.string().min(1).max(320),
  imapPass: z.string().max(1000).optional(),
  useSsl: z.boolean().optional(),
  folder: z.string().max(255).optional(),
  spamFolder: z.string().max(255).nullable().optional(),
  enabled: z.boolean().optional(),
  deleteOnFetch: z.boolean().optional(),
}).refine((v) => !v.spamFolder || v.spamFolder.toLowerCase() !== (v.folder ?? 'INBOX').toLowerCase(), {
  path: ['spamFolder'], message: 'Папка спама должна отличаться от «Входящих»',
});

emailRouter.get('/mail/imap-accounts', wrap(async (req, res) => {
  res.json(await listImapAccounts(viewerOf(req)));
}));

emailRouter.post('/mail/imap-accounts', wrap(async (req, res) => {
  res.status(201).json(await createImapAccount(viewerOf(req), imapAccountSchema.parse(req.body)));
}));

emailRouter.patch('/mail/imap-accounts/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('IMAP-ящик не найден') });
  res.json(await updateImapAccount(viewerOf(req), id, imapAccountSchema.parse(req.body)));
}));

// «Рабочий ящик»: переписка с клиентами видна команде в карточке контрагента.
emailRouter.put('/mail/imap-accounts/:id/team-feed', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('IMAP-ящик не найден') });
  const { teamFeed } = z.object({ teamFeed: z.boolean() }).parse(req.body);
  const agent = req.headers['user-agent'];
  res.json(await setMailboxTeamFeed(viewerOf(req), id, teamFeed, {
    login: req.auth?.login, ip: clientIp(req), userAgent: typeof agent === 'string' ? agent : null,
  }));
}));

emailRouter.delete('/mail/imap-accounts/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('IMAP-ящик не найден') });
  res.json(await deleteImapAccount(viewerOf(req), id));
}));

// Проверка IMAP-соединения по введённым данным (пустой пароль + id → сохранённый,
// но только при совпадении хоста, порта и логина — иначе пароль ушёл бы на чужой сервер).
emailRouter.post('/mail/imap-accounts/test', wrap(async (req, res) => {
  const body = imapAccountSchema.parse(req.body);
  const rawId = (req.body as { id?: unknown })?.id;
  const id = typeof rawId === 'number' ? rawId : undefined;
  const port = body.imapPort ?? 993;
  let pass = body.imapPass ?? '';
  let accessToken: string | undefined;
  if (!pass && id != null) {
    const row = await syncRowOf(viewerOf(req), id);
    if (row && (row.imapPass || row.authType === 'oauth')) {
      const norm = (v: string): string => v.trim().toLowerCase();
      const same = norm(body.imapHost) === norm(row.imapHost)
        && port === Number(row.imapPort)
        && norm(body.imapUser) === norm(row.imapUser);
      if (!same) {
        throw Object.assign(
          new Error(t('Сервер или логин изменены — введите пароль, чтобы проверить новое подключение')),
          { status: 400 },
        );
      }
      if (row.authType === 'oauth') {
        const { accessTokenFor } = await import('./mail-oauth.js');
        accessToken = await accessTokenFor(row.id);
      } else {
        pass = row.imapPass;
      }
    }
  }
  try {
    await verifyImap({
      host: body.imapHost, port, secure: body.useSsl !== false, user: body.imapUser,
      ...(accessToken ? { accessToken } : { pass }), folder: body.folder,
    });
    res.json({ ok: true });
  } catch (e) {
    throw Object.assign(new Error(`IMAP: ${(e as Error).message}`), { status: 400 });
  }
}));

// Ручной прогон синхронизации одного ящика («Синхронизировать сейчас»).
emailRouter.post('/mail/imap-accounts/:id/sync', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) { res.status(404).json({ error: t('IMAP-ящик не найден') }); return; }
  const row = await syncRowOf(viewerOf(req), id);
  if (!row) { res.status(404).json({ error: t('IMAP-ящик не найден') }); return; }
  // Под блокировкой ящика: параллельный проход того же ящика → 409 (M4).
  const { inserted } = await syncAccountLocked(row);
  res.json({ ok: true, inserted });
}));

// ─── Единый «Почтовый ящик»: приём (IMAP) + отправка (SMTP) как один аккаунт ──────
const mailboxSchema = z.object({
  name: z.string().max(200).optional(),
  email: z.string().min(1).max(320),
  password: z.string().max(1000).optional(),
  incomingHost: z.string().min(1).max(255),
  incomingPort: z.number().int().min(1).max(65535).optional(),
  incomingSsl: z.boolean().optional(),
  folder: z.string().max(255).optional(),
  spamFolder: z.string().max(255).nullable().optional(),
  leaveCopies: z.boolean().optional(),
  enabled: z.boolean().optional(),
  outgoingHost: z.string().min(1).max(255),
  outgoingPort: z.number().int().min(1).max(65535).optional(),
  outgoingSsl: z.boolean().optional(),
  smtpUseIncoming: z.boolean().optional(),
  smtpUser: z.string().max(320).optional(),
  smtpPass: z.string().max(1000).optional(),
  isDefault: z.boolean().optional(),
  // «Отправленные» на сервере (#60721): null — определять самому, '' — не забирать.
  sentFolder: z.string().max(255).nullable().optional(),
  appendSent: z.boolean().optional(),
}).refine((v) => !v.spamFolder || v.spamFolder.toLowerCase() !== (v.folder ?? 'INBOX').toLowerCase(), {
  path: ['spamFolder'], message: 'Папка спама должна отличаться от «Входящих»',
}).refine((v) => !v.sentFolder || ![(v.folder ?? 'INBOX'), v.spamFolder ?? ''].some((f) => f.toLowerCase() === v.sentFolder!.toLowerCase()), {
  path: ['sentFolder'], message: 'Папка «Отправленные» должна отличаться от «Входящих» и спама',
});

emailRouter.get('/mail/mailboxes', wrap(async (req, res) => {
  res.json(await listMailboxes(viewerOf(req)));
}));

emailRouter.get('/mail/mailboxes/:id/folders', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) {
    res.status(404).json({ error: t('Ящик не найден') });
    return;
  }
  const row = await syncRowOf(viewerOf(req), id);
  if (!row) {
    res.status(404).json({ error: t('Ящик не найден') });
    return;
  }
  res.json(await discoverImapFolders(row));
}));

emailRouter.post('/mail/mailboxes', wrap(async (req, res) => {
  res.status(201).json(await createMailbox(viewerOf(req), mailboxSchema.parse(req.body)));
}));

emailRouter.put('/mail/mailboxes/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Ящик не найден') });
  res.json(await updateMailbox(viewerOf(req), id, mailboxSchema.parse(req.body)));
}));

emailRouter.delete('/mail/mailboxes/:id', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) return res.status(404).json({ error: t('Ящик не найден') });
  res.json(await deleteMailbox(viewerOf(req), id));
}));

emailRouter.post('/mail/mailboxes/test', wrap(async (req, res) => {
  const body = mailboxSchema.parse(req.body);
  const rawId = (req.body as { id?: unknown })?.id;
  const id = typeof rawId === 'number' ? rawId : undefined;
  res.json(await testMailbox(viewerOf(req), body, id));
}));

// ─── OAuth: «Войти через Google/Microsoft/Яндекс» ────────────────────────────────
const OAUTH_PROVIDERS: readonly OAuthProviderKey[] = ['google', 'microsoft', 'yandex'];

function parseOAuthProvider(raw: string): OAuthProviderKey {
  if ((OAUTH_PROVIDERS as readonly string[]).includes(raw)) return raw as OAuthProviderKey;
  throw Object.assign(new Error(t('Неизвестный провайдер')), { status: 400 });
}

// Какие провайдеры настроены (для показа/скрытия кнопок в UI).
emailRouter.get('/mail/oauth/providers', wrap(async (_req, res) => {
  res.json(Object.fromEntries(OAUTH_PROVIDERS.map((p) => [p, providerConfigured(p)])));
}));

// URL окна авторизации (открывается фронтом в popup).
emailRouter.post('/mail/oauth/:provider/start', wrap(async (req, res) => {
  const p = parseOAuthProvider(String(req.params.provider));
  const acc = await accountId();
  res.json(buildAuthUrl(p, acc, req.auth!.userId));
}));

// Синхронизация ящика (id = id IMAP-якоря) — переиспользуем IMAP-движок.
emailRouter.post('/mail/mailboxes/:id/sync', wrap(async (req, res) => {
  const id = positiveId(req.params.id);
  if (id == null) { res.status(404).json({ error: t('Ящик не найден') }); return; }
  const row = await syncRowOf(viewerOf(req), id);
  if (!row) { res.status(404).json({ error: t('Ящик не найден') }); return; }
  const isFirstSync = row.lastSyncAt == null;
  const { inserted } = await syncAccountLocked(row);
  // Первичная загрузка нового ящика → сразу разобрать историю по полкам.
  if (isFirstSync && inserted > 0) {
    const { reclassifyAll } = await import('./classify.js');
    await reclassifyAll(row.userId).catch(() => {});
  }
  res.json({ ok: true, inserted });
}));

// «Проверить почту сейчас»: забрать новые письма из ВСЕХ включённых ящиков
// текущего пользователя (кнопка «Обновить» в почте). Фоновый цикл делает это раз
// в ~2 минуты; здесь — немедленно по требованию. Best-effort: ошибка одного
// ящика пишется в его last_error и не роняет проверку остальных.
emailRouter.post('/mail/check', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  const boxes = (await listImapAccounts(viewer)).filter((a) => a.enabled);
  let inserted = 0;
  const errors: string[] = [];
  for (const box of boxes) {
    const row = await syncRowOf(viewer, box.id);
    if (!row) continue;
    try {
      const r = await syncAccountLocked(row);
      inserted += r.inserted;
    } catch (e) {
      // Ящик прямо сейчас забирает фоновый опрос — его письма появятся и так.
      if (e instanceof MailboxBusyError) continue;
      const msg = e instanceof Error ? e.message : String(e);
      await saveSyncResult(row.id, row.lastUid, msg.slice(0, 500));
      errors.push(`${box.imapUser}: ${msg.slice(0, 120)}`);
    }
  }
  res.json({ inserted, checked: boxes.length, errors });
}));
