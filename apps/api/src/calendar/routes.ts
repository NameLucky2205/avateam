import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { meetingDetailsSchema } from './meeting-details.js';
import { meetingRepeatSchema } from './meeting-series.js';
import { meetingParticipants, respondToMeeting } from '../crm/meetings.js';
import { calendarInviteEmailsSchema, calendarInviteUserIdsSchema, meetingParticipantIdsSchema } from '../security/bounded-array.js';
import { isValidTimezone, taskViewScopeFields, t } from '@avateam/shared';
import {
  listAccounts, connectAccount, updateAccount, deleteAccount,
  createMeeting, updateMeeting, deleteMeeting, getEvents, getEventsSnapshot,
  type CalendarScope,
} from './model.js';
import { startGoogleOAuth, isGoogleConfigured } from './oauth.js';
import { buildAuthUrl } from '../email/mail-oauth.js';
import { icsForMeeting, inviteCandidates, sendInvites } from './invite.js';
import { outlookAppConfigured } from './outlook.js';
import { accountId } from '../metamodel.js';
import { getTimePreferences, saveTimePreferences, userTimezone } from '../user-timezone.js';
import { viewerOf } from '../auth/middleware.js';
import {
  listCalendarSuggestions, getCalendarSuggestion, acceptCalendarSuggestion, dismissCalendarSuggestion, parsePastedInvitation,
} from './suggestions.js';

/**
 * HTTP-поверхность модуля «Календарь». Монтируется в server.ts через
 * `app.use('/api', calendarRouter)` ПОД гейтом requireAuth (viewer из req.auth).
 */
export const calendarRouter: express.Router = express.Router();

/** Пробрасывает ошибки async-обработчика в Express `next`. */
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction): void => {
    fn(req, res).catch(next);
  };


// ─── Схемы валидации ──────────────────────────────────────────────────────────

const SCOPES = ['mine', 'team', 'all'] as const;

const eventsQuerySchema = z.object({
  ...taskViewScopeFields,
  taskUserId: z.coerce.number().int().positive().optional(),
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
  scope: z.enum(SCOPES).optional(),
  team: z.coerce.number().int().positive().optional(),
});

const accountInputSchema = z.object({
  provider: z.enum(['google', 'yandex', 'caldav', 'ics', 'outlook']),
  name: z.string().min(1).max(200),
  color: z.string().max(32).optional(),
  url: z.string().max(2000).optional(),
  email: z.string().max(320).optional(),
  username: z.string().max(320).optional(),
  password: z.string().max(1000).optional(),
});

const accountPatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  color: z.string().max(32).optional(),
  active: z.boolean().optional(),
});

const eventInputSchema = meetingDetailsSchema.extend({
  recordId: z.number().int().positive().nullable().optional(),
  participantIds: meetingParticipantIdsSchema,
  title: z.string().min(1).max(500),
  startAt: z.string().datetime({ offset: true }),
  endAt: z.string().datetime({ offset: true }).nullable().optional(),
  allDay: z.boolean().optional(),
  location: z.string().max(500).nullable().optional(),
});

const createEventSchema = eventInputSchema.extend({ repeat: meetingRepeatSchema.optional() });

const suggestionsQuerySchema = z.object({
  team: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
const invitationParseSchema = z.object({
  text: z.string().trim().min(1).max(32_000),
  timeZone: z.string().max(100).refine(isValidTimezone, 'Укажите действительный часовой пояс').optional(),
});
const timePreferencesSchema = z.object({
  personalTimeZone: z.string().max(100).refine(isValidTimezone, 'Укажите действительный часовой пояс').nullable(),
});

/** Парсит положительный целый id из params (иначе 400). */
function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw Object.assign(new Error('Некорректный идентификатор'), { status: 400 });
  }
  return id;
}

// ─── Маршруты ─────────────────────────────────────────────────────────────────

calendarRouter.get('/calendar/suggestions', wrap(async (req, res) => {
  const q = suggestionsQuerySchema.parse(req.query);
  res.json(await listCalendarSuggestions(viewerOf(req), { teamId: q.team, limit: q.limit }));
}));

calendarRouter.get('/calendar/suggestions/:id', wrap(async (req, res) => {
  res.json(await getCalendarSuggestion(viewerOf(req), String(req.params.id)));
}));

calendarRouter.get('/calendar/preferences', wrap(async (req, res) => {
  res.json(await getTimePreferences(viewerOf(req)));
}));

calendarRouter.patch('/calendar/preferences', wrap(async (req, res) => {
  const input = timePreferencesSchema.parse(req.body);
  res.json(await saveTimePreferences(viewerOf(req), input.personalTimeZone));
}));

calendarRouter.post('/calendar/invitations/parse', wrap(async (req, res) => {
  const input = invitationParseSchema.parse(req.body);
  res.json(parsePastedInvitation(input.text, input.timeZone ?? await userTimezone(viewerOf(req).userId)));
}));

calendarRouter.post('/calendar/suggestions/:id/accept', wrap(async (req, res) => {
  const input = eventInputSchema.partial().parse(req.body ?? {});
  res.status(201).json(await acceptCalendarSuggestion(viewerOf(req), String(req.params.id), input));
}));

calendarRouter.post('/calendar/suggestions/:id/dismiss', wrap(async (req, res) => {
  z.object({}).parse(req.body ?? {});
  res.json(await dismissCalendarSuggestion(viewerOf(req), String(req.params.id)));
}));

// Единое окно событий: задачи + встречи + внешние календари за [from, to).
calendarRouter.get('/calendar/events/snapshot', wrap(async (req, res) => {
  const q = eventsQuerySchema.parse(req.query);
  res.json(await getEventsSnapshot(viewerOf(req), new Date(q.from), new Date(q.to), q.scope ?? 'mine', q.team, {
    taskScope: q.taskScope, taskUserId: q.taskUserId,
  }));
}));

calendarRouter.get('/calendar/events', wrap(async (req, res) => {
  const q = eventsQuerySchema.parse({
    from: req.query.from,
    to: req.query.to,
    scope: req.query.scope,
    team: req.query.team,
    taskScope: req.query.taskScope,
    taskUserId: req.query.taskUserId,
  });
  const from = new Date(q.from);
  const to = new Date(q.to);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from.getTime() >= to.getTime()) {
    return res.status(400).json({ error: t('Некорректный диапазон from/to') });
  }
  const scope: CalendarScope = q.scope ?? 'mine';
  const events = await getEvents(viewerOf(req), from, to, scope, q.team, {
    taskScope: q.taskScope, taskUserId: q.taskUserId,
  });
  res.json(events);
}));

// Внешние подключения текущего пользователя.
calendarRouter.get('/calendar/accounts', wrap(async (req, res) => {
  res.json(await listAccounts(viewerOf(req)));
}));

calendarRouter.post('/calendar/accounts', wrap(async (req, res) => {
  const input = accountInputSchema.parse(req.body);
  res.status(201).json(await connectAccount(viewerOf(req), input));
}));

// Доступна ли Google-интеграция на сервере (заданы env-креды OAuth-приложения).
calendarRouter.get('/calendar/google/status', (_req, res) => {
  res.json({ configured: isGoogleConfigured() });
});

// Шаг 1 OAuth: вернуть URL согласия Google (фронт делает window.location = url).
calendarRouter.get('/calendar/oauth/google/start', wrap(async (req, res) => {
  res.json(startGoogleOAuth(viewerOf(req)));
}));

// Outlook / Microsoft 365: подключение через то же окно входа, что и почта
// (адрес возврата в Azure один — тип «календарь» несёт зашифрованный state).
calendarRouter.get('/calendar/outlook/status', (_req, res) => {
  res.json({ configured: outlookAppConfigured() });
});

calendarRouter.post('/calendar/oauth/outlook/start', wrap(async (req, res) => {
  const acc = await accountId();
  res.json(buildAuthUrl('microsoft', acc, req.auth!.userId, 'calendar'));
}));

// ─── Файл встречи (.ics) и приглашения сотрудникам ──────────────────────────
// Скачивание файла встречи: открывается в любом календаре (Outlook, Apple, Google).
calendarRouter.get('/calendar/events/:id/ics', wrap(async (req, res) => {
  const { filename, content } = await icsForMeeting(viewerOf(req), parseId(String(req.params.id)));
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(content);
}));

// Кого можно пригласить — активные сотрудники аккаунта с адресами.
calendarRouter.get('/calendar/invite-candidates', wrap(async (req, res) => {
  res.json(await inviteCandidates(viewerOf(req)));
}));

const inviteSchema = z.object({
  userIds: calendarInviteUserIdsSchema,
  emails: calendarInviteEmailsSchema,
  note: z.string().max(2000).optional(),
});

// Разослать приглашения (письмо с вложением .ics, METHOD:REQUEST).
calendarRouter.post('/calendar/events/:id/invite', wrap(async (req, res) => {
  const body = inviteSchema.parse(req.body ?? {});
  res.json(await sendInvites(viewerOf(req), parseId(String(req.params.id)), body));
}));

calendarRouter.patch('/calendar/accounts/:id', wrap(async (req, res) => {
  const patch = accountPatchSchema.parse(req.body);
  res.json(await updateAccount(viewerOf(req), parseId(String(req.params.id)), patch));
}));

calendarRouter.delete('/calendar/accounts/:id', wrap(async (req, res) => {
  res.json(await deleteAccount(viewerOf(req), parseId(String(req.params.id))));
}));

// Встречи (внутренние события календаря владельца).
calendarRouter.post('/calendar/events', wrap(async (req, res) => {
  const { repeat, ...input } = createEventSchema.parse(req.body);
  res.status(201).json(await createMeeting(viewerOf(req), input, { repeat }));
}));

calendarRouter.patch('/calendar/events/:id', wrap(async (req, res) => {
  const input = eventInputSchema.parse(req.body);
  res.json(await updateMeeting(viewerOf(req), parseId(String(req.params.id)), input));
}));

calendarRouter.delete('/calendar/events/:id', wrap(async (req, res) => {
  res.json(await deleteMeeting(viewerOf(req), parseId(String(req.params.id))));
}));


calendarRouter.get('/calendar/events/:id/participants', wrap(async (req, res) => {
  res.json(await meetingParticipants(parseId(String(req.params.id)), viewerOf(req)));
}));
calendarRouter.post('/calendar/events/:id/response', wrap(async (req, res) => {
  const { response } = z.object({ response: z.enum(['accepted', 'declined', 'tentative']) }).strict().parse(req.body);
  res.json(await respondToMeeting(parseId(String(req.params.id)), viewerOf(req), response));
}));
