import './runtime/preload-env.js';
import { processRole, shutdownTimeoutMs } from './runtime/server-role.js';
import { startForRole } from './runtime/roles.js';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { changelogRouter } from './changelog/routes.js';
import { syncChangelogOnStart } from './changelog/startup.js';
import { userActivityRouter } from './user-activity-routes.js';
import { recordPresenceRouter } from './record-presence-routes.js';
import { holidayRouter } from './holiday-routes.js';
import { userAvatarRouter } from './user-avatar-routes.js';
import { avatarColumnsSql } from './user-avatar-meta.js';
import { CAN_BE_ASSIGNEE_SQL } from './assignee-validation.js';
import { readFileSync } from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { z } from 'zod';
import {
  getLocalizedFieldTypes,
  registerLocaleCatalog,
  setLocaleProvider,
  t,
} from '@avateam/shared';
import { EN_CATALOG } from '@avateam/shared/i18n/en';
import {
  clientLocaleMiddleware,
  defaultServerCurrency,
  defaultServerLocale,
  requestLocale,
} from './client-locale.js';
import { pool, runWithAccount, closeDatabasePools } from './db.js';
import { runWithPermissionRole } from './permission-context.js';
import { permissionRolesRouter } from './permission-roles.js';
import { taskSettingsRouter } from './task-settings-routes.js';
import { crmRouter } from './crm/routes.js';
import { dataQualityRouter } from './data-quality-routes.js';
import { replyTemplatesRouter } from './email/reply-templates.js';
import { clientTimeZoneMiddleware } from './client-timezone.js';
import { inPrimaryAccount } from './primary-account.js';
import { captureRostelecomBody, rostelecomRouter } from './channels/rostelecom.js';
import { accountId, getObjectTypeByKey } from './metamodel.js';
import { isRecordAuditor } from './records.js';
import { openapiRouter } from './openapi.js';
import { securityRouter } from './security/routes.js';
import { inboundGuard, safeEqual } from './security/inbound-guard.js';
import { gitAdminRouter, gitWebhookRouter } from './git/routes.js';
import { captureRawBody } from './git/webhook.js';
import { jsonBody } from './security/json-body.js';
import { makeLimiter } from './security/rate-limit.js';
import {
  assertExternalArrayLength,
  NOTIFICATION_MUTED_TYPES_MAX,
  notificationsReadSchema,
  rolePermissionsSchema,
} from './security/bounded-array.js';
import { plannersRouter } from './planners/routes.js';
import {
  getPermissions, setPermissions, type PermissionInput,
} from './permissions.js';
import { listNotifications, markRead, getPrefs, setPrefs, notificationDigest } from './notifications.js';
import { notificationEmailStatus, requestNotificationEmailCode, verifyNotificationEmail } from './notification-email.js';
import { adminRouter } from './admin.js';
import { channelsRouter } from './channels/routes.js';
import { channelBotsRouter } from './channels/bots/routes.js';
import { helpdeskRouter } from './helpdesk/routes.js';
import { handleBotWebhook } from './channels/bots/webhook.js';
import { parseTelegramUpdate } from './channels/telegram.js';
import { parseWhatsAppUpdate } from './channels/whatsapp.js';
import { parseMaxUpdate } from './channels/max.js';
import { ingestInbound } from './channels/inbound.js';
import { receiveInboundEmail } from './email/inbound-webhook.js';
import { createTelegramLinkCode, telegramLinkStatus, tryRedeemTelegramLinkCode, unlinkTelegram } from './channels/telegram-link.js';
import { bindingsRouter } from './email/bindings.js';
import { authRouter } from './auth/routes.js';
import { attachSession, requireAuth, requireRole } from './auth/middleware.js';
import { runtimeInfo } from './runtime/node-version.js';
import { readBuildInfo } from './runtime/build-info.js';
import { queryOutboxHealth, readWorkerHeartbeat } from './runtime/worker-health.js';
import { getWorkerHealth } from './worker.js';
import { sectionGate } from './sections.js';
import { teamsRouter } from './teams-routes.js';
import { directoriesRouter } from './directories.js';
import { dataTagsRouter } from './data-tags/routes.js';
import { localizeZodIssues, zodMessage } from './zod-message.js';
import { aiRouter } from './ai/agents.js';
import { registerIdParams } from './http/id-params.js';
import { requestTiming } from './http/request-timing.js';
import { emailRouter } from './email/routes.js';
import { bugReportsRouter } from './bug-reports.js';
import { bugCaptureExternalRouter, bugCaptureTokensRouter } from './routes/bug-capture-routes.js';
import { documentWorkflowsRouter } from './document-workflows/routes.js';
import { contractTemplatesRouter } from './document-workflows/templates/routes.js';
import { contractsRouter } from './contracts/routes.js';
import { calendarRouter } from './calendar/routes.js';
import { handleGoogleCallback } from './calendar/oauth.js';
import { mcpRouter } from './mcp/routes.js';
import { webhooksRouter } from './webhooks/routes.js';
import { workflowsRouter } from './workflows/routes.js';
import { startBackground } from './runtime/background.js';
import { createLifecycle } from './runtime/lifecycle.js';
import type { Stoppable } from './runtime/scheduler.js';
import { financeRouter } from './finance/routes.js';
import { loadEditionPlugin } from './edition/loader.js';
import { mountAuthedEditionGates, mountPreAuthEditionGates } from './edition/gates.js';
import { appLogsEnabled, logger, takeLogShutdownOwnership } from './logger.js';
import { installProcessGuards } from './process-guards.js';
import pinoHttp from 'pino-http';
import { httpLogSerializers } from './security/log-redact.js';
import { appLogsRouter, genReqId, logContextMiddleware } from './app-logs/http.js';
import { wrap } from './routes/shared.js';
import {
  handleBootstrap,
  handleGetObjectType,
  handleGetObjectTypeTransitions,
  handleListObjectTypes,
} from './routes/bootstrap-routes.js';
import { boardsRouter } from './routes/boards-routes.js';
import { devRoadmapRouter } from './routes/dev-roadmap-routes.js';
import { devSprintsRouter } from './routes/dev-sprints-routes.js';
import { devIntakeRouter } from './routes/dev-intake-routes.js';
import { devIdeasRouter } from './routes/dev-ideas-routes.js';
import { devAgentRunsRouter } from './routes/dev-agent-runs-routes.js';
import { devProjectUpdatesRouter } from './routes/dev-project-updates-routes.js';
import { devReleaseRouter } from './routes/dev-release-routes.js';
import { devQaRouter } from './routes/dev-qa-routes.js';
import { devForecastRouter } from './routes/dev-forecast-routes.js';
import { devExportRouter } from './routes/dev-export-routes.js';
import { devIncidentsRouter } from './routes/dev-incidents-routes.js';
import { devEpicsRouter } from './routes/dev-epics-routes.js';
import { devDecisionsRouter } from './routes/dev-decisions-routes.js';
import { devViewsRouter } from './routes/dev-views-routes.js';
import { devDeliveriesRouter } from './routes/dev-deliveries-routes.js';
import { devPublicationsRouter } from './routes/dev-publications-routes.js';
import { devSecurityIngestRouter, devSecurityRouter } from './routes/dev-security-routes.js';
import { devDesignRouter } from './routes/dev-design-routes.js';
import { devDocsReminderRouter } from './routes/dev-docs-reminder-routes.js';
import { devRepoDocsRouter } from './routes/dev-repo-docs-routes.js';
import { meetingOutcomesRouter } from './routes/meeting-outcomes-routes.js';
import { kbEngagementRouter } from './routes/kb-engagement-routes.js';
import { kbHealthRouter } from './routes/kb-health-routes.js';
import { kbTicketRouter } from './routes/kb-ticket-routes.js';
import { devAgentAnalyticsRouter } from './routes/dev-agent-analytics-routes.js';
import { wikiRouter } from './routes/wiki-routes.js';
import { recordsRouter } from './routes/records-routes.js';
import { recordExtrasRouter } from './routes/record-extras-routes.js';
import { reportsRouter } from './routes/reports-routes.js';
import { contactsDadataRouter } from './routes/contacts-dadata-routes.js';

registerLocaleCatalog('en', EN_CATALOG);
setLocaleProvider(() => requestLocale());

const app = express();
const server = createServer(app);
let background: Stoppable | undefined;
const lifecycle = createLifecycle({
  server,
  stopBackground: () => background?.stop() ?? Promise.resolve(),
  closeDatabase: closeDatabasePools,
  closeLogs: takeLogShutdownOwnership(),
  logger,
  timeoutMs: shutdownTimeoutMs,
});
// Requests already admitted continue; keep-alive requests arriving during drain
// receive an explicit readiness failure without starting more database work.
app.use((_req, res, next) => {
  if (lifecycle.isDraining) {
    res.set('Connection', 'close').status(503).json({ ok: false, draining: true });
    return;
  }
  next();
});
// За реверс-прокси (nginx/caddy) включаем доверие к X-Forwarded-For, иначе req.ip =
// IP прокси и ip-allowlist/rate-limit входа работают по нему. ВКЛЮЧАТЬ только при
// реальном прокси (TRUST_PROXY=1 | 'loopback' | CIDR) — иначе XFF можно подделать.
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(tp) ? Number(tp) : tp);
}
// helmet ПЕРВЫМ middleware: security-заголовки (HSTS, X-Content-Type-Options,
// X-Frame-Options, Referrer-Policy и т.п.). CSP на API отключён — эндпоинты отдают
// JSON, а не HTML, поэтому CSP тут бесполезен; CSP для фронтенда настраивается на
// реверс-прокси (nginx/caddy), который раздаёт HTML.
app.use(helmet({ contentSecurityPolicy: false }));
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
});
// Включает чтение тела и авторизацию; измеряет подготовку ответа, не сеть.
app.use('/api', requestTiming());
// CORS-allowlist вместо открытого cors(): разрешаем только фронтенд из env
// (CORS_ORIGIN или WEB_URL, несколько origin'ов — через запятую). credentials не
// нужны — авторизация по Bearer-токену в заголовке, не по кукам.
app.use(cors({
  origin: (process.env.CORS_ORIGIN || process.env.WEB_URL || 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
}));
// Вебхуки ботов разбираются своим парсером с малым пределом: тело читается ДО
// проверки секрета, а событие мессенджера весит единицы килобайт. Общий парсер
// ниже увидит уже разобранное тело и пропустит его.
app.use('/api/inbound/bot', jsonBody({ limit: 256 * 1024 }));
// Вебхук GitLab подписывает сырые байты тела — их сохраняем для проверки HMAC.
app.use('/api/inbound/gitlab', jsonBody({ limit: 5 * 1024 * 1024, verify: captureRawBody }));
// Ростелеком подписывает исходные байты JSON: сохраняем до общего парсера.
app.use('/api/inbound/phone/rostelecom', jsonBody({ limit: 256 * 1024, verify: captureRostelecomBody }));
app.use(jsonBody({ limit: 5 * 1024 * 1024 }));

// Идентификаторы в адресе проверяем один раз на всё приложение.
//
// Раньше «abc» доезжало до SQL, и человек получал 500 с текстом драйвера
// PostgreSQL — заодно наружу утекало устройство базы. Проверять в каждом из
// двух десятков маршрутов бессмысленно: одно забытое место возвращает всё как
// было. Здесь же правило одно и обойти его нельзя.
//
// Ноль и отрицательные отсекаем: записей с такими номерами не бывает, а
// «58488.5» и число длиннее допустимого — это тоже мусор, а не запись.
/*
 * Проверка числовых параметров маршрута вынесена в http/id-params.ts.
 *
 * Дело не в аккуратности: прежняя версия отвечала 404 прямо из проверки
 * параметра — то есть ДО того, как Express находил нужный маршрут, — и уносила
 * с собой все собирательные пути под /api/records (search, counts, funnel,
 * batch, export, import). В списке задач это выглядело как красная плашка
 * «Маршрут не найден: POST /api/records/search» поверх пустого списка.
 */
registerIdParams(app);
// Структурированное HTTP-логирование запросов/ответов. Токены сессий, MCP-ключи
// и секреты вебхуков (в заголовках, url и query) из журнала вырезаются —
// security/log-redact.ts; иначе они оседают в каждой строке доступа.
// С журналом в базе (DATABASE_URL_LOGS) номер запроса — UUID, а не счётчик с
// нуля на каждый запуск: журнал живёт дольше процесса (app-logs/http.ts).
app.use(pinoHttp({ logger, serializers: httpLogSerializers, ...(appLogsEnabled ? { genReqId } : {}) }));
app.use(attachSession); // заполняет req.auth по Bearer-токену (аноним проходит дальше)
app.use(clientLocaleMiddleware);
// Номер запроса, пользователь и аккаунт — в каждую запись журнала внутри запроса.
if (appLogsEnabled) app.use(logContextMiddleware);

// ─────────────────────────────────────────────────────────────────────────
// ПУБЛИЧНЫЕ роуты (до гейта requireAuth)
// ─────────────────────────────────────────────────────────────────────────

// Версия выпуска в ответе health: после выкладки видно, что на сервере именно она.
const APP_VERSION = (() => {
  try { return (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? null; }
  catch { return null; }
})();
// Коммит и время сборки (#271): по ним выкладка сверяет, что поднялась именно
// новая сборка, а QA — что на проде. SHA репозитория закрытого проекта не секрет.
const BUILD_INFO = readBuildInfo(new URL('../../../', import.meta.url));
app.get('/api/health', wrap(async (_req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, version: APP_VERSION, commit: BUILD_INFO.commit, builtAt: BUILD_INFO.builtAt });
}));
app.get('/api/public/config', (_req, res) => {
  res.json({
    defaultLocale: defaultServerLocale(),
    defaultCurrency: defaultServerCurrency(),
  });
});
// Версия Node, пульс воркера и лаг outbox — только владельцу и администраторам:
// публично версия Node подсказала бы, какие уязвимости не закрыты (#282).
// attachSession уже отработал выше; requireRole поднимает ALS-контекст аккаунта.
app.get('/api/health/runtime', requireRole('owner', 'admin'), wrap(async (_req, res) => {
  const outbox = await queryOutboxHealth(pool);
  res.json({
    ...runtimeInfo(),
    worker: processRole === 'api' ? await readWorkerHeartbeat(pool) : getWorkerHealth(),
    outbox,
  });
}));

// Вход/выход/текущий пользователь
app.use('/api', authRouter);

// Вебхуки внешних платформ: приходят без Bearer-токена. Подлинность — общий секрет
// inboundGuard (в URL вебхука ?secret=… или заголовком X-Webhook-Secret). GET-хендшейк
// WhatsApp — исключение: Meta проверяет hub.verify_token (свой механизм).
// Анти-абьюз: мягкий rate-limit 120 запросов/мин на IP на всю группу /api/inbound (в
// дополнение к секрет-гейту). Ставится ДО объявления роутов, иначе слой их не покроет.
// Боты (/api/inbound/bot/:id) — свой лимит: Telegram и MAX шлют события всех
// ботов с немногих адресов, и общий лимит 120/мин отвечал бы им 429.
const inboundLimiter = makeLimiter(60_000, 120);
// GitLab — тоже свой: push, MR, pipeline и deployment одного пуша идут пачкой с
// одного адреса, а после четырёх отказов подряд GitLab выключает вебхук сам.
app.use('/api/inbound', (req: Request, res: Response, next: NextFunction) =>
  (req.path.startsWith('/bot/') || req.path.startsWith('/gitlab/') ? next() : inboundLimiter(req, res, next)));
app.use('/api/inbound/bot', makeLimiter(60_000, 1200));
app.use('/api/inbound/gitlab', makeLimiter(60_000, 1200));
// Загружаем редакционный плагин (Enterprise из ee/ или Community Edition fallback)
// ДО монтирования pre-auth и MCP-маршрутов, чтобы гейты работали единообразно.
const editionPlugin = await loadEditionPlugin();
editionPlugin.mountPreAuthRoutes(app);
mountPreAuthEditionGates(app, editionPlugin);

// Своя подпись провайдера; сессия пользователя и общий inbound-секрет не нужны.
app.use('/api/inbound/phone/rostelecom', rostelecomRouter);
// Публичные вебхуки каналов идут ДО requireAuth, поэтому контекст аккаунта не
// установлен, а accountId() под RLS его не найдёт. Всю работу вебхука ведём в
// контексте основного аккаунта (primary-account.ts), иначе приём падает.
async function ingestInAccount(msg: Parameters<typeof ingestInbound>[0]): Promise<void> {
  await inPrimaryAccount(() => ingestInbound(msg));
}

// Боты из «Настройки → Каналы»: свой адрес и секрет у каждого. Telegram и MAX
// шлют секрет заголовком, Wazzup — в адресе (?secret=, вырезается из журналов).
// Подлинность и аккаунт — по самому боту.
app.post('/api/inbound/bot/:id', wrap(async (req, res) => {
  const answer = await handleBotWebhook(Number(req.params.id), {
    header: (name) => req.get(name),
    query: (name) => (typeof req.query[name] === 'string' ? (req.query[name] as string) : undefined),
    body: req.body,
  });
  res.status(answer.status).json(answer.body);
}));

app.post('/api/inbound/telegram/webhook', inboundGuard, wrap(async (req, res) => {
  const msg = parseTelegramUpdate(req.body);
  if (msg) {
    // Код привязки (Настройки → Каналы → Telegram) перехватывается ДО обычного
    // омниканального роутинга — иначе шестизначный код осел бы в ленте случайной
    // задачи как обращение неизвестного контакта. Проверка кода тоже идёт в
    // контексте аккаунта: раньше она звала accountId() без него, и на боевом
    // любое сообщение вида «HELLO» или «1234» (похоже на код) давало 500.
    await inPrimaryAccount(async () => {
      const redeemed = await tryRedeemTelegramLinkCode(msg.text, msg.externalId);
      if (!redeemed) await ingestInbound(msg);
    });
  }
  res.json({ ok: true }); // Telegram ждёт 200, чтобы не повторять доставку
}));
/*
 * Верификация вебхука Meta (WhatsApp).
 *
 * Без токена маршрут отвечал challenge кому угодно: подтвердить подписку на наш
 * адрес мог любой чужой WhatsApp-аккаунт. Приём сообщений при этом закрыт
 * секретом, но шум и расход лимитов — уже вред, а «настроим потом» на боевом
 * означает «никогда». Токен не задан — отказ, как у остальных входящих.
 */
app.get('/api/inbound/whatsapp/webhook', (req, res) => {
  const verifyToken = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
  const mode = req.query['hub.mode'];
  const token = typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : '';
  const challenge = req.query['hub.challenge'];
  if (!verifyToken) {
    logger.warn('whatsapp verify: WHATSAPP_VERIFY_TOKEN не задан — подписка отклонена');
    res.status(503).send('verify token not configured');
    return;
  }
  if (mode === 'subscribe' && safeEqual(token, verifyToken)) {
    res.type('text/plain').send(challenge ? String(challenge) : 'ok');
    return;
  }
  res.status(403).send('forbidden');
});
app.post('/api/inbound/whatsapp/webhook', inboundGuard, wrap(async (req, res) => {
  const msg = parseWhatsAppUpdate(req.body);
  if (msg) await ingestInAccount(msg);
  res.json({ ok: true });
}));
app.post('/api/inbound/max/webhook', inboundGuard, wrap(async (req, res) => {
  const msg = parseMaxUpdate(req.body);
  if (msg) await ingestInAccount(msg);
  res.json({ ok: true });
}));

/** Экранирование для страницы OAuth-callback: она открыта без входа. */
export function escapeOAuthHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}
const OAUTH_CLOSE_SCRIPT = 'setTimeout(()=>window.close(),2500)';
const OAUTH_CLOSE_SCRIPT_HASH = createHash('sha256').update(OAUTH_CLOSE_SCRIPT).digest('base64');

// OAuth-callback подключения ящика: сюда возвращает браузер ОКНО провайдера
// (Google/Microsoft/Яндекс) после подтверждения пользователем. Без requireAuth —
// защита через шифрованный state (см. mail-oauth.parseState).
app.get('/api/mail/oauth/:provider/callback', wrap(async (req, res) => {
  const providerRaw = String(req.params.provider);
  const { code, state, error, error_description: errorDescription } = req.query as Record<string, string | undefined>;
  /*
   * Всё, что попадает в страницу, экранируется, и скрипты, кроме своего
   * закрытия окна, запрещены CSP. Было (аудит 16.10.2026): error и
   * error_description из адреса вставлялись в HTML как есть — открытая
   * страница без входа исполняла скрипт из ссылки на том же origin, где в
   * localStorage лежит токен сессии.
   */
  const page = (title: string, body: string): string => {
    const escapedTitle = escapeOAuthHtml(title);
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-" + OAUTH_CLOSE_SCRIPT_HASH + "'");
    return `<!doctype html><meta charset="utf-8"><title>${escapedTitle}</title>
     <body style="font-family:system-ui;display:grid;place-items:center;height:90vh">
       <div style="text-align:center"><h2>${escapedTitle}</h2><p>${escapeOAuthHtml(body)}</p></div>
       <script>${OAUTH_CLOSE_SCRIPT}</script></body>`;
  };
  if (error || !code || !state) {
    // error_description от провайдера полезнее кода — показываем целиком.
    const detail = [error, errorDescription].filter(Boolean).join(': ') || t('нет кода авторизации');
    logger.warn({ module: 'mail-oauth', provider: providerRaw, error, errorDescription }, 'oauth callback error');
    res.status(400).send(page(t('Подключение отменено'), String(detail).slice(0, 500)));
    return;
  }
  try {
    const { handleCallback } = await import('./email/mail-oauth.js');
    if (providerRaw !== 'google' && providerRaw !== 'microsoft' && providerRaw !== 'yandex') {
      res.status(400).send(page(t('Ошибка'), t('неизвестный провайдер'))); return;
    }
    const { email, sendWarning, next } = await handleCallback(providerRaw, code, state);
    // Ящик Microsoft: следом второй вход — разрешение отправлять через Graph.
    if (next) { res.redirect(next); return; }
    // Ящик Microsoft подключён, но Graph отказал — отправка не пойдёт: говорим сразу.
    res.send(sendWarning
      ? page(
        t('Ящик подключён, отправка не разрешена'),
        t('{email}: письма принимаются, но не отправляются. {warning}', { email, warning: sendWarning }),
      )
      : page(t('Ящик подключён'), t('{email} — окно можно закрыть.', { email })));
  } catch (e) {
    const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : 400;
    res.status(status).send(page(t('Не удалось подключить'), e instanceof Error ? t(e.message) : t('ошибка')));
  }
}));

// Вебхук GitLab: коммит, MR, пайплайн и выкладка отражаются в задаче, на
// которую ссылались («fixes #59671», ветка AVA-59671). Подпись (signing token)
// или X-Gitlab-Token, журнал доставок и обработка после ответа — git/webhook.ts.
// Общий inboundGuard не стоит намеренно: секрет в URL попал бы в журналы.
app.use('/api', gitWebhookRouter);

// Входящая почта от почтового шлюза: письмо на адрес записи, привязанный адрес
// или с тегом записи в теме ложится в её ленту, иначе — омниканальный приём.
// Публичный (как и прочие вебхуки): подлинность подтверждает inboundGuard,
// работа идёт в контексте основного аккаунта (email/inbound-webhook.ts).
app.post('/api/inbound/email/webhook', inboundGuard, wrap(async (req, res) => {
  res.status(201).json(await receiveInboundEmail(req.body));
}));

// MCP-сервер для внешних AI (Claude/Cursor). Монтируется ДО общего гейта:
//   • POST /api/mcp — публичный JSON-RPC, сам валидирует API-ключ → Viewer;
//   • /api/mcp/keys (GET/POST/DELETE) — управление ключами, защищено requireAuth
//     ВНУТРИ роутера (attachSession выше уже заполнил req.auth для сессии).
app.use('/api', mcpRouter);
// Приём уязвимостей зависимостей (OSV/CI/MCP/admin, GitLab #450) — своя проверка auth/RBAC.
app.use('/api', devSecurityIngestRouter);
// Внешний приём багов со сторонних стендов и расширения браузера (#349): авторизация по bugcap_ токену.
app.use('/api', bugCaptureExternalRouter);

// Самодокументирование API: GET /api/openapi.json + GET /api/docs (офлайн).
// В production роутер требует сессию owner/admin (attachSession уже отработал).
app.use('/api', openapiRouter);

// Публичный OAuth-callback Google Calendar: браузерный редирект приходит без
// Bearer-токена, поэтому маршрут ДО гейта — личность пользователя берётся из
// подписанного state. Создаёт подключение и возвращает пользователя в веб-приложение.
app.get('/api/calendar/oauth/google/callback', wrap(async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const webUrl = (process.env.WEB_URL || 'http://localhost:5173').replace(/\/$/, '');
  if (!code || !state) { res.redirect(`${webUrl}/?calendar=google-error`); return; }
  try {
    await handleGoogleCallback(code, state);
    res.redirect(`${webUrl}/?calendar=google-connected`);
  } catch (err) {
    logger.warn({ module: 'calendar-oauth', err }, 'google calendar oauth callback failed');
    res.redirect(`${webUrl}/?calendar=google-error`);
  }
}));

// ─────────────────────────────────────────────────────────────────────────
// ГЕЙТ: всё ниже требует валидной сессии
// ─────────────────────────────────────────────────────────────────────────
app.use('/api', requireAuth);

// Multi-tenant: устанавливаем контекст аккаунта запроса в ALS — обёртка пула (db.ts)
// ставит app.current_account на каждое соединение → RLS изолирует данные аккаунта.
app.use('/api', (req, _res, next) => {
  if (!req.auth) { next(); return; }
  const auth = req.auth;
  void runWithAccount(auth.accountId, () => runWithPermissionRole(auth.userId, () => next())).catch(next);
});
// Пояс браузера (X-Time-Zone) — для «сегодня» и дат без времени, когда у
// человека нет личного пояса, а организация на умолчании UTC (жучки №204–№210).
app.use('/api', clientTimeZoneMiddleware);

// Редакционные маршруты (в Enterprise — /api/ee/license и др.; в CE — no-op).
const editionAuthedRouter = express.Router();
editionPlugin.mountAuthedRoutes(editionAuthedRouter);
app.use('/api', editionAuthedRouter);

// Гейты коммерческих модулей и CE-лимитов (в Enterprise активны, в CE → 402).
mountAuthedEditionGates(app, editionPlugin);

// Разделы, закрытые администратором, отдают 403 на своих маршрутах. Стоит ПОСЛЕ
// контекста аккаунта: набор разделов читается из БД под RLS этого аккаунта.
app.use('/api', sectionGate);
// «Что нового» после обновления (changelog/): невиденное, все версии, «посмотрел».
app.use('/api', changelogRouter);
app.use('/api', userActivityRouter);
app.use('/api', recordPresenceRouter);
app.use('/api', userAvatarRouter);
app.use('/api', holidayRouter);
app.use('/api', permissionRolesRouter);
app.use('/api', taskSettingsRouter);
app.use('/api', crmRouter);
app.use('/api', dataQualityRouter);
app.use('/api', replyTemplatesRouter);

// Метамодель
app.get('/api/field-types', (_req, res) => res.json(getLocalizedFieldTypes(requestLocale())));
/**
 * Стартовые данные одним запросом: типы объектов, команды и сохранённые фильтры
 * активного раздела.
 *
 * Раньше приложение при входе делало это тремя обращениями, причём фильтры
 * ждали ответа по типам — то есть две волны ожидания подряд, пока человек
 * смотрит на пустой экран.
 *
 * Каждый раздел данных берётся своей функцией — теми же, что за отдельными
 * ручками, — поэтому права проверяются ровно так же. Сбой одного раздела не
 * рушит остальные: без команд или фильтров приложение работает, без типов — нет.
 */
app.get('/api/bootstrap', wrap(handleBootstrap));

app.get('/api/object-types', wrap(handleListObjectTypes));
app.get('/api/object-types/:key', wrap(handleGetObjectType));
app.get('/api/object-types/:key/transitions', wrap(handleGetObjectTypeTransitions));

// Команды (рабочие пространства): чтение — все роли, изменения — owner/admin
app.use('/api', teamsRouter);

// Справочники (управляемые списки значений): чтение — все роли, изменения — owner/admin
app.use('/api', directoriesRouter);

// Планировщики (автосоздание записей по расписанию): чтение — все роли, изменения —
// owner/admin (requireRole внутри роутера). Свип tickPlanners — в worker.
app.use('/api', plannersRouter);

// Метки данных (Data Tags): конфиг меток — owner/admin (гейт в роутере), строки
// данных у записей + сводки — все роли. Питают агрегатами вычисляемые поля (calc).
app.use('/api', dataTagsRouter);

// ИИ-агенты с базой знаний (RAG-lite): чтение/запуск — все роли, изменения — owner/admin
app.use('/api', aiRouter);

// Исходящие вебхуки (HMAC-подпись): управление — только owner/admin (requireRole
// внутри роутера на путях /webhooks). Доставка событий — в worker.ts (fan-out).
app.use('/api', webhooksRouter);
// Репозитории Git и журнал событий вебхука — владелец и администратор (GitLab #162).
app.use('/api', gitAdminRouter);

// No-code конструктор WORKFLOW (автоматизации): CRUD/история — любой Viewer на
// чтение, create/update/delete — owner/admin (проверка внутри model). Триггеры
// записей и расписаний исполняются в worker.ts (onDomainEvent + tickSchedules).
app.use('/api', workflowsRouter);

// Уведомления текущего пользователя: список (+счётчик непрочитанных) и пометка прочитанным.
// Длина ids ограничена в notificationsReadSchema до разбора элементов.
app.get('/api/notifications', wrap(async (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : undefined;
  res.json(await listNotifications(req.auth!.userId, limit, req.query.browser === '1'));
}));
app.post('/api/notifications/read', wrap(async (req, res) => {
  const { ids } = notificationsReadSchema.parse(req.body ?? {});
  await markRead(req.auth!.userId, ids);
  res.json({ ok: true });
}));
// Дайджест непрочитанного (группировка по типу) + настройки уведомлений (мьют типов).
app.get('/api/notifications/digest', wrap(async (req, res) => {
  res.json(await notificationDigest(req.auth!.userId));
}));
// Настройки интерфейса пользователя (тема, акцент, шапка, выбранная команда).
// Хранятся на сервере, чтобы рабочее место выглядело одинаково на любом
// устройстве, а выбранная команда не слетала после обновления вкладки.
app.get('/api/me/ui-prefs', wrap(async (req, res) => {
  const { getUiPrefs } = await import('./ui-prefs.js');
  res.json(await getUiPrefs(req.auth!.userId));
}));
app.patch('/api/me/ui-prefs', wrap(async (req, res) => {
  const { patchUiPrefs } = await import('./ui-prefs.js');
  res.json(await patchUiPrefs(req.auth!.userId, req.body));
}));

app.get('/api/notifications/prefs', wrap(async (req, res) => {
  const userId = req.auth!.userId;
  res.json({ ...await getPrefs(userId), emailStatus: await notificationEmailStatus(userId) });
}));
app.put('/api/notifications/prefs', wrap(async (req, res) => {
  const body = (req.body ?? {}) as { mutedTypes?: unknown; digestEnabled?: unknown };
  // Длина до фильтра строк в setPrefs. Не-массив по-прежнему отклоняет setPrefs.
  assertExternalArrayLength(body.mutedTypes, NOTIFICATION_MUTED_TYPES_MAX, 'mutedTypes');
  const userId = req.auth!.userId;
  res.json({ ...await setPrefs(userId, body), emailStatus: await notificationEmailStatus(userId) });
}));

app.post('/api/notifications/email/code', makeLimiter(60 * 60_000, 12), wrap(async (req, res) => {
  z.object({}).strict().parse(req.body ?? {});
  await requestNotificationEmailCode(req.auth!.userId);
  res.json({ ok: true });
}));
app.post('/api/notifications/email/verify', makeLimiter(15 * 60_000, 30), wrap(async (req, res) => {
  const { code } = z.object({ code: z.string().max(80) }).strict().parse(req.body);
  await verifyNotificationEmail(req.auth!.userId, code);
  res.json({ ok: true });
}));

// Привязка Telegram (Настройки → Каналы): самообслуживание, доступно любой
// роли — это личный канал доставки уведомлений, а не настройка аккаунта.
app.get('/api/notifications/telegram', wrap(async (req, res) => {
  res.json(await telegramLinkStatus(req.auth!.userId));
}));
app.post('/api/notifications/telegram/link-code', wrap(async (req, res) => {
  res.json(await createTelegramLinkCode(req.auth!.userId));
}));
app.delete('/api/notifications/telegram', wrap(async (req, res) => {
  await unlinkTelegram(req.auth!.userId);
  res.json({ ok: true });
}));

// Наблюдатель записи (record_assignees.role='auditor') читает, но не мутирует
// ЭТУ запись — единая точка на все не-GET методы под /api/records/:id/* (Express
// матчит app.use по префиксу пути, поэтому и /api/records/:id/comment, .../status
// и т. п. проходят через неё же; параметры маршрута вроде :id извлекаются из
// самого пути монтирования). Собирательные роуты (/records/search, /records/counts,
// /records/batch, ...) не задевает: там req.params.id — не число, проверка молча
// пропускает запрос дальше. Закрывает дыру: раньше мутации проверялись только
// через can(type, accountRole, 'edit') — по роли аккаунта, а не по роли на
// конкретной записи (docs/plan-vs-singularity.md §1.2).
app.use('/api/records/:id', (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'GET') { next(); return; }
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) { next(); return; }
  isRecordAuditor(id, req.auth!.userId)
    .then((isAuditor) => {
      if (isAuditor) {
        res.status(403).json({ error: t('Роль «наблюдатель» на этой записи — доступно только чтение') });
        return;
      }
      next();
    })
    .catch(next);
});

// Ошибки браузера: «белый экран» у пользователя виден только ему, а чинить
// его по пересказу — гадание. Пишем стек в журнал API.
const clientErrorSchema = z.object({
  message: z.string().max(2000),
  stack: z.string().max(8000).optional(),
  url: z.string().max(500).optional(),
  extra: z.string().max(2000).optional(),
});

app.post('/api/client-errors', wrap(async (req, res) => {
  const e = clientErrorSchema.parse(req.body);
  logger.error({ module: 'client', userId: req.auth?.userId, ...e }, 'browser error');
  res.json({ ok: true });
}));

// Доски разработки и аналитика проектов (routes/boards-routes.ts)
app.use('/api', boardsRouter);
// Спринты внутри постоянных досок разработки (routes/dev-sprints-routes.ts, GitLab #150)
app.use('/api', devSprintsRouter);
app.use('/api', devRoadmapRouter);
// Входящие разработки (intake/triage, дежурные по кругу; routes/dev-intake-routes.ts)
app.use('/api', devIntakeRouter);
// Экран «Замыслы» проекта: идеи, варианты, голосование и превращение в эпик (GitLab #399)
app.use('/api', devIdeasRouter);
// Объект и экран «Прогон агента»: находки и качество прогона (GitLab #382)
app.use('/api', devAgentRunsRouter);
// Апдейты здоровья проектов, проектная история и снимки плана (routes/dev-project-updates-routes.ts)
app.use('/api', devProjectUpdatesRouter);
// Отчёт по релизам разработки: что сломали и что починили (routes/dev-release-routes.ts)
app.use('/api', devReleaseRouter);
// Очередь QA «Проверка» и быстрые действия проверки (routes/dev-qa-routes.ts, GitLab #429)
app.use('/api', devQaRouter);
// Загрузка команды, недельная ёмкость и прогноз Монте-Карло R5 (routes/dev-forecast-routes.ts)
app.use('/api', devForecastRouter);
// Выгрузка видов «Разработки» и проекта целиком в XLSX/CSV (routes/dev-export-routes.ts)
app.use('/api', devExportRouter);
// Учёт производственных сбоев: запись, выкладка, причина, урок и MTTR (routes/dev-incidents-routes.ts, GitLab #448)
app.use('/api', devIncidentsRouter);
// Эпики внутри релизов (#414), журнал решений ADR (#433) и сводка уязвимостей (#450)
app.use('/api', devEpicsRouter);
app.use('/api', devDecisionsRouter);
app.use('/api', devViewsRouter);
app.use('/api', devSecurityRouter);
// Поставки релизов заказчикам и обещания (#418, #449) + публикации релизов и актуализация БЗ (#419)
app.use('/api', devDeliveriesRouter);
app.use('/api', devPublicationsRouter);
// Путь дизайна (#430), напоминание об обновлении документации (#434) и зеркало документации из репозитория (#435)
app.use('/api', devDesignRouter);
app.use('/api', devDocsReminderRouter);
app.use('/api', devRepoDocsRouter);
// Совещания разработки (#436), вовлечённость и обратная связь БЗ (#438, #439), аналитика агентов (#451)
app.use('/api', meetingOutcomesRouter);
app.use('/api', kbEngagementRouter);
app.use('/api', kbHealthRouter);
app.use('/api', kbTicketRouter);
app.use('/api', devAgentAnalyticsRouter);
// Отчёты разработки, вики и база знаний техподдержки (routes/wiki-routes.ts)
app.use('/api', wikiRouter);
// Записи, фильтры, пакетные операции, экспорт/импорт, корзина, связи, теги (routes/records-routes.ts)
app.use('/api', recordsRouter);
// Документы, время, токены, git, вложения/файлы, кнопки, хроника, комментарии, исполнители (routes/record-extras-routes.ts)
app.use('/api', recordExtrasRouter);
// Сохранённые фильтры, отчёты, дашборды, подписки, метрики, обзор (routes/reports-routes.ts)
app.use('/api', reportsRouter);
// Контакты, подсказки/сверка DaData и сквозной поиск (routes/contacts-dadata-routes.ts)
app.use('/api', contactsDadataRouter);

// Омниканальный приём (Email/Telegram/MAX/… → лицо или задача) — все роли
app.use('/api', channelsRouter);
app.use('/api', channelBotsRouter);
// Очередь обращений: «Взять в работу» и тумблер автораспределения (helpdesk/).
app.use('/api', helpdeskRouter);

// Багрепорты кнопки-жучка: отправка — любой авторизованный, консоль —
// owner/admin/ответственный (проверки внутри роутера).
app.use('/api', bugReportsRouter);
app.use('/api', bugCaptureTokensRouter);

// Почтовый клиент (модуль «Почта»): личный ящик пользователя. Все роли —
// видимость скоупится mailbox_id владельца внутри email/model.ts.
app.use('/api', emailRouter);

// Доступ к финансам проверяется по учётной записи внутри financeRouter.
app.use('/api', financeRouter);

// Email-привязки (произвольный адрес → объект): чтение всем, запись owner/admin
// (RBAC внутри bindingsRouter). Питают inbound-маршрутизацию resolveInboundTarget.
app.use('/api', bindingsRouter);

// Календарь (мои задачи + встречи + внешние календари): все роли — задачи под
// RBAC (records), встречи/подключения личные (скоуп owner/user внутри model.ts).
app.use('/api', calendarRouter);
app.use('/api', documentWorkflowsRouter);
app.use('/api', contractTemplatesRouter);
// Типовые договоры (NDA, партнёрский): форма с ИНН и БИК, создание и реестр номеров.
app.use('/api', contractsRouter);

/**
 * Users (для исполнителей, @упоминаний, фильтров) — все роли.
 *
 * kind и status отдаём наравне с именем: без них выбор исполнителя не мог
 * отличить агента от человека (шесть агентов терялись в хвосте списка) и
 * предлагал назначить задачу на заблокированную учётку. Пароли, почта и
 * настройки агента сюда не попадают — только то, что нужно списку.
 */
app.get('/api/users', wrap(async (_req, res) => {
  const acc = await accountId();
  res.json((await pool.query(
    `SELECT id, login, (name||' '||surname) AS name, role, type,
            kind, status, ${CAN_BE_ASSIGNEE_SQL} AS "canBeAssignee",
            agent_model AS "agentModel", ${avatarColumnsSql('users')}
       FROM users WHERE account_id=$1 ORDER BY id`, [acc]
  )).rows);
}));

// Детальные права доступа по типам объектов × роль (admin/member).
// Чтение текущих прав — owner/admin; изменение — только owner/admin.
const permissionsBodySchema = z.object({
  permissions: rolePermissionsSchema,
});
/*
 * Права несуществующего типа — 404, а не набор по умолчанию.
 *
 * `/api/object-types/nope/permissions` отвечал 200 с правами admin/member:
 * опечатка в ключе выглядела как настроенный тип, которого нет.
 */
app.get('/api/object-types/:key/permissions',
  requireRole('owner', 'admin'),
  wrap(async (req, res) => {
    const key = String(req.params.key);
    if (!(await getObjectTypeByKey(key))) {
      res.status(404).json({ error: t('Тип объекта не найден') });
      return;
    }
    res.json(await getPermissions(key));
  }));
app.put('/api/object-types/:key/permissions',
  requireRole('owner', 'admin'),
  wrap(async (req, res) => {
    const { permissions } = permissionsBodySchema.parse(req.body ?? {});
    res.json(await setPermissions(String(req.params.key), permissions as PermissionInput[]));
  }));

// Безопасность входа: аудит входов + IP-allowlist (owner/admin). Управление —
// auth-харден (login-guard оборачивает сам /auth/login выше, до гейта).
app.use('/api', requireRole('owner', 'admin'), securityRouter);

// Журнал приложения из базы логов (owner/admin; роль проверяет и сам роутер).
app.use('/api/app-logs', appLogsRouter());

// Конструкторы (поля/статусы/кнопки) — переконфигурация системы: только
// owner/admin. Рядовой member работает с записями, но не меняет метамодель.
// Монтируем ПОСЛЕДНИМ из /api-роутов, чтобы requireRole не перехватывал запросы
// к роутам выше (Express прогоняет middleware слоя для любого пути под '/api').
app.use('/api', requireRole('owner', 'admin'), adminRouter);

/*
 * Неизвестный путь под /api — тоже JSON.
 *
 * Express отдавал HTML («Cannot POST /api/…»), а клиент разбирает ответ как
 * JSON: вместо понятного «маршрут не найден» человек получал ошибку разбора.
 */
app.use('/api', (req: Request, res: Response) => {
  res.status(404).json({
    error: t('Маршрут не найден: {method} {path}', {
      method: req.method,
      path: req.originalUrl.split('?')[0] ?? '',
    }),
  });
});

// Обработчик ошибок
/**
 * Последний рубеж: наружу уходит либо наша ошибка, либо ничего.
 *
 * Раньше отдавался err.message как есть, и вместе с пятисоткой наружу уезжал
 * текст драйвера PostgreSQL — с именами таблиц и ограничений
 * («record_assignees_user_id_fkey»). Это и непонятно человеку, и подсказка
 * тому, кто изучает чужую систему.
 *
 * Наши ошибки помечены status и написаны для человека — их отдаём. Всё
 * остальное — «Внутренняя ошибка», а подробности пишем в журнал: там они
 * нужны, там их и ищут.
 */
app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) {
    return res.status(400).json({ error: zodMessage(err), details: localizeZodIssues(err.issues) });
  }
  /*
   * Разбор тела запроса падал сообщением от парсера — по-английски и про
   * позицию в строке: «Expected property name or '}' in JSON at position 1».
   * Человеку, который смотрит на форму, это ничего не объясняет, а «position 1»
   * ещё и намекает на устройство сервера. Говорим, что случилось, по-русски.
   */
  if (err instanceof SyntaxError && (err as { type?: string }).type === 'entity.parse.failed') {
    return res.status(400).json({ error: t('Тело запроса — не JSON: проверьте формат отправляемых данных') });
  }
  if ((err as { type?: string })?.type === 'entity.too.large') {
    return res.status(413).json({ error: t('Тело запроса слишком велико') });
  }
  const status = err?.status ?? 500;
  if (status >= 500) {
    logger.error({ err, path: req.path, method: req.method }, 'необработанная ошибка запроса');
    return res.status(status).json({ error: t('Внутренняя ошибка') });
  }
  /*
   * Код отказа рядом с текстом: экрану нужно отличить «закрытая задача
   * вернётся в работу — спросить человека» (closed_task, жучок №158) от
   * прочих 409, не разбирая формулировку. Только словесные коды: цифровые
   * коды драйвера базы наружу не отдаём.
   */
  const code = typeof err?.code === 'string' && /^[a-z][a-z_]*$/i.test(err.code) ? err.code : undefined;
  const rawMessage = typeof err?.message === 'string' && err.message ? err.message : 'Ошибка запроса';
  const error = requestLocale() !== 'ru' ? t(rawMessage) : rawMessage;
  res.status(status).json({ error, ...(code ? { code } : {}) });
});

// Отказы фоновых промисов — в журнал, а не падение всего API (process-guards.ts).
installProcessGuards(logger);

const PORT = Number(process.env.API_PORT || 4000);
startForRole(processRole, (onListening) => {
  server.listen(PORT, () => {
    if (!lifecycle.isDraining) console.log(`AVATEAM API on http://localhost:${PORT}`);
    onListening();
    // Старт после выкладки: записи changes/*.md → «Что нового», выпуск версии по порогу.
    void syncChangelogOnStart();
  });
}, () => { background = startBackground(); }, () => lifecycle.isDraining);
