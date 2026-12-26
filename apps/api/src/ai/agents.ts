import { normalizeAssistantRecordLinks, recordCreateSchema, t } from '@avateam/shared';
import express, { type NextFunction, type Request, type Response } from 'express';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { requestLocale } from '../client-locale.js';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { datesTimeZone } from '../user-timezone.js';
import { getRecord, type Viewer } from '../records.js';
import { getPage as getWikiPage } from '../dev/wiki.js';
import { AiUnavailableError, getAiProvider, type ChatMessage } from './provider.js';
import { boundedHistory, type PriorMessage } from './chat-context.js';
import { chatToolOutput } from './chat-tool-output.js';
import { chatToolDefs, describeAction, findChatTool, isWriteTool, runChatTool } from './chat-tools.js';
import {
  appendAssistantMessage, appendUserMessage, createChat, deleteChat,
  getChat, listChats, ownsChat, recentMessages, renameChat,
} from './chats.js';
import { collectReferences, mergeReferences, type RecordReference } from './references.js';
import { log } from '../logger.js';
import { normalizeToolArguments } from './tool-arguments.js';
import { ACTION_VERSION, actionContextPrompt, applyTaskShortcuts, taskActionDetails, type ActionContext } from './action-context.js';
import { InvalidToolArgs } from '../mcp/args.js';

/** Дочерний логгер модуля ИИ-агентов. */
const lg = log('ai');

// ИИ-агенты с базой знаний (RAG-lite). Агент хранит персону (system_prompt) и
// параметры генерации; к нему привязаны текстовые источники (база знаний).
// Запуск агента (runAgent) делает простой word-overlap retrieval по источникам
// без векторов и эмбеддингов, подмешивает топ-совпадения в system-промпт и зовёт
// общий ИИ-провайдер (офлайн-безопасный мок при отсутствии ключа).

// ─────────────────────────────────────────────────────────────────────────
// Константы retrieval / генерации
// ─────────────────────────────────────────────────────────────────────────

const MIN_WORD_LEN = 3;           // слова короче — шум (предлоги, союзы)
const TOP_SOURCES = 3;            // сколько релевантных источников подмешивать
const FALLBACK_SOURCES = 2;       // если совпадений нет — общий контекст
const SOURCE_CLIP_CHARS = 1200;   // обрезка контента источника в промпте
const RUN_MAX_TOKENS = 500;
const RUN_SYSTEM_FALLBACK = 'Ты — ассистент рабочей платформы. Отвечай кратко и по делу на русском языке.';
const RUN_SYSTEM_FALLBACK_EN = 'You are an assistant for the workspace platform. Answer concisely and to the point in English.';

// Боевой чат с инструментами (function-calling)
// Потолок генерации финального ответа. Рассуждающие модели тратят на ход мысли
// сотни токенов до первой строки ответа (у main — около 500), и при прежних 800
// лимит кончался посреди рассуждения: человек получал пустой ответ вместо текста.
const CHAT_MAX_TOKENS = 2000;
const CHAT_MAX_ITERATIONS = 5;        // защита от зацикливания tool-loop
/*
 * Инструкций две, по числу возможных положений дел.
 *
 * Обещание, которого платформа не выполнит, давать нельзя: агент с
 * toolsEnabled: false не может ни искать, ни менять, и велеть ему
 * «использовать инструменты» — значит получить пересказ этого обещания
 * человеку («я бы поискал таск, но доступа к вашим системам у меня нет»).
 * Панели инструменты положены, поэтому она получает первую инструкцию.
 */
const CHAT_SYSTEM_WITH_TOOLS =
  'Ты — ассистент рабочей платформы. Используй инструменты, чтобы искать и менять данные. ' +
  'Прежде чем отвечать про задачи, сделки, контакты и проекты — ищи их инструментами, а не по памяти. ' +
  // Ключ типа человек не знает и знать не обязан: он у нас под рукой.
  // Без этой строки ассистент на «создай задачу» переспрашивал objectTypeKey.
  'Ключ типа записи не спрашивай у человека — посмотри list_object_types (задача обычно task). ' +
  // Жучок №157: на «Какие мои задачи просрочены?» модель искала полнотекстом
  // слово «просроченные» и находила договор с этим словом в названии.
  'Про свои задачи — просроченные, на сегодня, на неделю, открытые — спрашивай my_tasks, а не search_records; ' +
  'перескажи правило отбора из ответа (поле rule) и перечисли задачи с номерами и сроками. ' +
  // GitLab #48: все даты в ответах инструментов уже переведены в пояс пользователя.
  'Даты и сроки в ответах инструментов уже переведены в пояс пользователя (формат ДД.ММ.ГГГГ ЧЧ:ММ) — ' +
  'называй их ровно так, без пересчёта часового пояса. ' +
  // Правило домена, а не схемы: задача без исполнителя и срока не создастся, и
  // предлагать такое действие — значит показать человеку кнопку, которая упадёт.
  'У задачи обязательны исполнитель (assigneeIds) и срок (dueAt): если они не названы, спроси, а не выдумывай. ' +
  // GitLab #308: ответы по базе знаний строго с источниками и без галлюцинаций.
  'Для вопросов по регламентам, инструкциям и базе знаний используй инструменты wiki_search (space: wiki, helpdesk или all) и wiki_get. ' +
  'Опирайся только на найденные доступные пользователю статьи и указывай название источника; если доступной статьи нет — честно отвечай «не нашёл» и не выдумывай правила или шаги. ' +
  'Черновик ответа клиенту отправляет только человек — никогда не обещай автоотправку. ' +
  'Отвечай кратко, по делу, на русском языке.';
const CHAT_SYSTEM_WITH_TOOLS_EN =
  'You are an assistant for the workspace platform. Use tools to search and update data. ' +
  'Before answering about tasks, deals, contacts, or projects, look them up with tools rather than from memory. ' +
  'Do not ask the user for an objectTypeKey — check list_object_types instead (a task is usually "task"). ' +
  'For the user\'s own tasks (overdue, due today, this week, open), call my_tasks rather than search_records; ' +
  'summarize the selection rule from the response (field "rule") and list the tasks with IDs and due dates. ' +
  'Dates and deadlines returned by tools are already converted to the user\'s timezone — ' +
  'report them as returned without shifting timezones. ' +
  'Tasks require an assignee (assigneeIds) and a due date (dueAt): if either is missing, ask instead of guessing. ' +
  'For policies, SOPs, and knowledge base questions, use wiki_search (space: wiki, helpdesk, or all) and wiki_get. ' +
  'Rely only on accessible articles you find and cite the article title; if no accessible article exists, honestly say you could not find it and do not invent rules or steps. ' +
  'Customer reply drafts are only sent by a human — never promise automatic sending. ' +
  'Answer concisely and to the point in English.';
const CHAT_NAVIGATION = 'Для перехода к записи используй только её номер с решёткой, например #60225: интерфейс сам сделает внутреннюю ссылку. Не придумывай домен или URL платформы. На вопрос, как открыть найденную запись, предложи нажать её номер или карточку под ответом. Если просят найти запись, дай кратко название, статус, исполнителя и срок; технический разбор решения — только по запросу.';
const CHAT_NAVIGATION_EN =
  'To link to a record, use only its number with a hash sign, e.g. #60225: the UI turns it into an internal link automatically. ' +
  'Do not invent a domain or platform URL. If asked how to open a found record, suggest clicking its #ID or the card below the reply. ' +
  'When asked to find a record, briefly provide its title, status, assignee, and due date; give technical breakdowns only when requested.';

const CHAT_SYSTEM_PLAIN =
  'Ты — ассистент рабочей платформы. Доступа к данным платформы у тебя нет: ' +
  'отвечай на то, что знаешь сам, а если нужны записи — прямо скажи, что не видишь их. ' +
  'Отвечай кратко, по делу, на русском языке.';
const CHAT_SYSTEM_PLAIN_EN =
  'You are an assistant for the workspace platform. You do not have access to platform data: ' +
  'answer from general knowledge, and if records are needed, state clearly that you cannot see them. ' +
  'Answer concisely and to the point in English.';

export function defaultRunSystemPrompt(): string {
  return requestLocale() === 'en' ? RUN_SYSTEM_FALLBACK_EN : RUN_SYSTEM_FALLBACK;
}

export function defaultChatSystemPrompt(toolsEnabled: boolean): string {
  const isEn = requestLocale() === 'en';
  if (toolsEnabled) return isEn ? CHAT_SYSTEM_WITH_TOOLS_EN : CHAT_SYSTEM_WITH_TOOLS;
  return isEn ? CHAT_SYSTEM_PLAIN_EN : CHAT_SYSTEM_PLAIN;
}

function chatNavigationPrompt(): string {
  return requestLocale() === 'en' ? CHAT_NAVIGATION_EN : CHAT_NAVIGATION;
}

// ─────────────────────────────────────────────────────────────────────────
// Типы
// ─────────────────────────────────────────────────────────────────────────

export interface AgentListItem {
  id: number;
  name: string;
  model: string | null;
  sourceCount: number;
}

export interface AgentSource {
  id: number;
  title: string;
  content: string;
}

export interface AgentDetail {
  id: number;
  name: string;
  systemPrompt: string;
  model: string | null;
  temperature: number;
  provider: string | null;     // openai | anthropic | openai-compatible | mock | null=по env
  toolsEnabled: boolean;       // разрешены ли инструменты-действия над данными
  sources: AgentSource[];
}

export interface AgentPatch {
  name?: string;
  systemPrompt?: string;
  model?: string | null;
  temperature?: number;
  provider?: string | null;
  toolsEnabled?: boolean;
}

export interface RunResult {
  text: string;
  usedSources: Array<{ id: number; title: string }>;
  /**
   * 'matched' — источники действительно совпали с запросом; 'general' — ни один
   * не подошёл, и они переданы модели лишь как общий контекст. Разделение нужно,
   * чтобы интерфейс не выдавал случайный источник за основание ответа.
   */
  sourcesKind: 'matched' | 'general';
}

interface AgentRow {
  id: number;
  name: string;
  system_prompt: string;
  model: string | null;
  temperature: number;
  provider: string | null;
  tools_enabled: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// CRUD агентов
// ─────────────────────────────────────────────────────────────────────────

/** Список агентов аккаунта с числом источников. */
export async function listAgents(): Promise<AgentListItem[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT a.id, a.name, a.model,
            (SELECT count(*)::int FROM ai_sources s WHERE s.agent_id = a.id) AS "sourceCount"
       FROM ai_agents a WHERE a.account_id=$1 ORDER BY a.name, a.id`,
    [acc]
  )).rows as AgentListItem[];
  return rows;
}

/** Один агент со своими источниками; null если не найден в аккаунте. */
export async function getAgent(id: number): Promise<AgentDetail | null> {
  const acc = await accountId();
  const head = (await pool.query(
    'SELECT id, name, system_prompt, model, temperature, provider, tools_enabled FROM ai_agents WHERE id=$1 AND account_id=$2',
    [id, acc]
  )).rows[0] as AgentRow | undefined;
  if (!head) return null;
  const sources = (await pool.query(
    'SELECT id, title, content FROM ai_sources WHERE agent_id=$1 ORDER BY id',
    [id]
  )).rows as AgentSource[];
  return {
    id: head.id,
    name: head.name,
    systemPrompt: head.system_prompt,
    model: head.model,
    temperature: Number(head.temperature),
    provider: head.provider,
    toolsEnabled: head.tools_enabled === true,
    sources,
  };
}

/** Создать агента. name обязателен; остальное — с дефолтами схемы. */
export async function createAgent(input: {
  name: string;
  systemPrompt?: string;
  model?: string | null;
  temperature?: number;
  provider?: string | null;
  toolsEnabled?: boolean;
}): Promise<AgentDetail> {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO ai_agents (account_id, name, system_prompt, model, temperature, provider, tools_enabled)
     VALUES ($1,$2,$3,$4,COALESCE($5, 0.5),$6,COALESCE($7, false))
     RETURNING id`,
    [acc, input.name, input.systemPrompt ?? '', input.model ?? null,
     input.temperature ?? null, input.provider ?? null, input.toolsEnabled ?? null]
  )).rows[0] as { id: number } | undefined;
  if (!row) throw new Error('Не удалось создать агента');
  const created = await getAgent(row.id);
  if (!created) throw new Error('Агент создан, но не читается');
  return created;
}

/** Частично обновить агента. Меняются только переданные поля. */
export async function updateAgent(id: number, patch: AgentPatch): Promise<AgentDetail | null> {
  const acc = await accountId();
  await ensureAgentOwned(acc, id);

  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) { params.push(patch.name); sets.push(`name=$${params.length}`); }
  if (patch.systemPrompt !== undefined) { params.push(patch.systemPrompt); sets.push(`system_prompt=$${params.length}`); }
  if (patch.model !== undefined) { params.push(patch.model); sets.push(`model=$${params.length}`); }
  if (patch.temperature !== undefined) { params.push(patch.temperature); sets.push(`temperature=$${params.length}`); }
  if (patch.provider !== undefined) { params.push(patch.provider); sets.push(`provider=$${params.length}`); }
  if (patch.toolsEnabled !== undefined) { params.push(patch.toolsEnabled); sets.push(`tools_enabled=$${params.length}`); }

  if (sets.length) {
    params.push(id, acc);
    await pool.query(
      `UPDATE ai_agents SET ${sets.join(', ')} WHERE id=$${params.length - 1} AND account_id=$${params.length}`,
      params
    );
  }
  return getAgent(id);
}

/** Удалить агента (источники уходят каскадом по FK). */
export async function deleteAgent(id: number): Promise<void> {
  const acc = await accountId();
  await ensureAgentOwned(acc, id);
  await pool.query('DELETE FROM ai_agents WHERE id=$1 AND account_id=$2', [id, acc]);
}

// ─────────────────────────────────────────────────────────────────────────
// Источники базы знаний
// ─────────────────────────────────────────────────────────────────────────

/** Добавить источник к агенту. account_id берётся у агента (тот же аккаунт). */
export async function addSource(agentId: number, input: { title: string; content: string }): Promise<AgentSource> {
  const acc = await accountId();
  await ensureAgentOwned(acc, agentId);
  const row = (await pool.query(
    `INSERT INTO ai_sources (account_id, agent_id, title, content)
     VALUES ($1,$2,$3,$4) RETURNING id, title, content`,
    [acc, agentId, input.title, input.content]
  )).rows[0] as AgentSource | undefined;
  if (!row) throw new Error('Не удалось добавить источник');
  return row;
}

/** Удалить источник по id (в пределах текущего аккаунта). */
export async function deleteSource(id: number): Promise<void> {
  const acc = await accountId();
  const r = await pool.query('DELETE FROM ai_sources WHERE id=$1 AND account_id=$2', [id, acc]);
  if (!r.rowCount) throw Object.assign(new Error('Источник не найден'), { status: 404 });
}

// ─────────────────────────────────────────────────────────────────────────
// RAG-lite retrieval + запуск агента
// ─────────────────────────────────────────────────────────────────────────

/**
 * Запустить агента: собрать запрос (опц. с контекстом записи), выбрать
 * релевантные источники простым словарным пересечением, подмешать их в system
 * и вызвать ИИ-провайдер. Офлайн-безопасно (мок-провайдер без ключа).
 */
export async function runAgent(
  id: number, opts: { prompt: string; recordId?: number; viewer: Viewer }
): Promise<RunResult> {
  const agent = await getAgent(id);
  if (!agent) throw Object.assign(new Error('Агент не найден'), { status: 404 });

  const userPrompt = await buildUserPrompt(opts.prompt, opts.viewer, opts.recordId);
  const picked = pickSources(agent.sources, userPrompt);
  const system = buildSystem(agent.systemPrompt, picked.sources);

  const text = await getAiProvider().complete({ system, prompt: userPrompt, maxTokens: RUN_MAX_TOKENS });
  return {
    text,
    usedSources: picked.sources.map((s) => ({ id: s.id, title: s.title })),
    sourcesKind: picked.kind,
  };
}

/**
 * Собирает пользовательский запрос. Если задан recordId — подмешивает тему записи
 * и последнее входящее/комментарий (по образцу aiDraftForRecord в records.ts).
 *
 * Доступ к записи проверяется тем же getRecord, что и везде. Раньше здесь был
 * голый `SELECT title FROM records WHERE id=$1`: запуск агента открыт всем ролям,
 * и любой сотрудник, подставив чужой recordId, получал тему записи и последнее
 * сообщение клиента в тексте ответа — в обход прав на запись.
 */
async function buildUserPrompt(prompt: string, viewer: Viewer, recordId?: number): Promise<string> {
  const base = prompt.trim();
  if (recordId == null) return base;

  const rec = await getRecord(recordId, viewer) as { title?: string } | null;
  if (!rec) return base; // записи нет или она не видна — просто отдаём исходный запрос

  // is_hidden=false: контекст уезжает внешнему ИИ-провайдеру и подписывается
  // «Сообщение клиента». Внутреннему комментарию там не место ни по смыслу, ни
  // по конфиденциальности.
  const lastMsg = (await pool.query(
    `SELECT text FROM record_actions
      WHERE record_id=$1 AND text IS NOT NULL
        AND (direction='in' OR type='comment')
        AND is_hidden = false
      ORDER BY id DESC LIMIT 1`,
    [recordId]
  )).rows[0] as { text: string } | undefined;

  const isEn = requestLocale() === 'en';
  const context = [
    rec.title ? `${isEn ? 'Subject' : 'Тема'}: ${rec.title}` : null,
    lastMsg?.text ? `${isEn ? 'Customer message' : 'Сообщение клиента'}: ${lastMsg.text}` : null,
  ].filter(Boolean).join('\n');

  return context ? `${base}\n\n${context}`.trim() : base;
}

/**
 * RAG-lite выбор источников без векторов. Релевантность = частота вхождений слов
 * запроса (нормализованных, длиной ≥ MIN_WORD_LEN) в title+content источника.
 * Топ-TOP_SOURCES с релевантностью > 0; если совпадений нет — первые FALLBACK_SOURCES
 * как общий контекст. Контент каждого источника обрезается до SOURCE_CLIP_CHARS.
 */
function pickSources(
  sources: readonly AgentSource[], query: string
): { sources: AgentSource[]; kind: 'matched' | 'general' } {
  if (sources.length === 0) return { sources: [], kind: 'matched' };

  const queryWords = tokenize(query);
  const scored = sources.map((s) => ({ source: s, score: relevance(queryWords, s) }));
  const relevant = scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_SOURCES)
    .map((x) => x.source);

  const chosen = relevant.length > 0 ? relevant : sources.slice(0, FALLBACK_SOURCES);
  return {
    sources: chosen.map((s) => ({ ...s, content: clip(s.content) })),
    kind: relevant.length > 0 ? 'matched' : 'general',
  };
}

/** Сумма частот вхождений слов запроса в нормализованный текст источника. */
function relevance(queryWords: readonly string[], source: AgentSource): number {
  if (queryWords.length === 0) return 0;
  const haystack = tokenize(`${source.title} ${source.content}`);
  if (haystack.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const w of haystack) freq.set(w, (freq.get(w) ?? 0) + 1);
  let score = 0;
  for (const w of new Set(queryWords)) score += freq.get(w) ?? 0;
  return score;
}

/** Нормализация: lowercase, разбивка на слова, фильтр по минимальной длине. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= MIN_WORD_LEN);
}

/** Обрезать длинный источник, не разрывая базовую читаемость. */
function clip(content: string): string {
  if (content.length <= SOURCE_CLIP_CHARS) return content;
  return `${content.slice(0, SOURCE_CLIP_CHARS).trimEnd()}…`;
}

/** Сформировать system-промпт: персона агента + выбранные источники (если есть). */
function buildSystem(systemPrompt: string, sources: readonly AgentSource[]): string {
  const persona = systemPrompt.trim() || defaultRunSystemPrompt();
  if (sources.length === 0) return persona;
  const kb = sources.map((s) => `### ${s.title}\n${s.content}`).join('\n\n');
  const kbHeader = requestLocale() === 'en'
    ? 'Knowledge base (use to answer):'
    : 'База знаний (используй для ответа):';
  return `${persona}\n\n${kbHeader}\n${kb}`;
}

/** Проверить принадлежность агента аккаунту; иначе 404. */
async function ensureAgentOwned(acc: number, agentId: number): Promise<void> {
  const r = await pool.query('SELECT 1 FROM ai_agents WHERE id=$1 AND account_id=$2', [agentId, acc]);
  if (!r.rowCount) throw Object.assign(new Error('Агент не найден'), { status: 404 });
}

// ─────────────────────────────────────────────────────────────────────────
// Боевой чат с инструментами (function-calling loop)
// ─────────────────────────────────────────────────────────────────────────

/** Действие, предложенное ассистентом и ждущее подтверждения человека. */
export interface ProposedAction {
  tool: string;
  version?: number;
  details?: string;
  /** Подпись для человека: поступок, а не вызов инструмента. */
  title: string;
  args: Record<string, unknown>;
}

export interface ChatResult {
  text: string;
  /** Непусто, когда ассистент предлагает изменить данные. */
  actions?: ProposedAction[];
  /** Записи, которых ассистент касался: ответ должен быть кликабельным. */
  references?: RecordReference[];
}

interface ChatAgentConfig {
  systemPrompt: string;
  provider: string | null;
  toolsEnabled: boolean;
}

/**
 * Запустить ассистента в режиме диалога с инструментами под правами человека.
 *
 * Цикл: провайдер получает messages + описания инструментов; читающие вызовы
 * исполняются здесь же (runChatTool под viewer), результат возвращается модели,
 * и разговор продолжается до финального текста или лимита шагов.
 *
 * Пишущий вызов цикл прерывает. Ассистент не создаёт задачу и не меняет статус
 * молча: он возвращает предложенное действие человеку, тот видит поступок
 * словами и нажимает «Сделать» (POST /api/ai/act). Ошибка модели в аргументах
 * видна до того, как попала в общие данные, а не после.
 */
export async function runAiAgent(
  prompt: string,
  viewer: Viewer,
  opts: { agentId?: number; context?: Omit<ActionContext, 'userId'>; history?: readonly (PriorMessage & { references?: readonly RecordReference[] })[] } = {},
): Promise<ChatResult> {
  const config = await resolveChatConfig(opts.agentId);
  const provider = getAiProvider({ provider: config.provider });
  const tools = config.toolsEnabled ? chatToolDefs() : undefined;
  // Без контекста (шаг ai_agent воркфлоу) пояс был жёстко 'UTC': «срок в
  // пятницу» становился 23:59 UTC — в Якутске уже суббота (жучок №214). Берём
  // пояс человека, от чьего имени работает агент: личный → организации.
  const timeZone = opts.context?.timeZone ?? await datesTimeZone(viewer.userId || null);
  const context: ActionContext = { now: new Date(), ...opts.context, timeZone, userId: viewer.userId };

  // История принадлежит человеку, но доступ к записи или статье БЗ с прошлого вопроса мог
  // измениться. Перед повторной выдачей ссылки проверяем его заново.
  const previous = config.toolsEnabled ? mergeReferences((opts.history ?? []).slice(-20).reverse()
    .flatMap(m => m.role === 'assistant' ? [...(m.references ?? [])] : [])) : [];
  const known: RecordReference[] = [];
  for (const ref of previous) {
    if (ref.kind === 'wiki' || ref.objectTypeKey === 'wiki') {
      const page = await getWikiPage(ref.id, viewer, ref.space ?? 'wiki').catch(() => null);
      if (page) known.push(...collectReferences('wiki_get', page));
      continue;
    }
    const record = await getRecord(ref.id, viewer);
    if (record) known.push(...collectReferences('get_record', record));
  }
  const knownRecordIds = known.filter(r => r.kind !== 'wiki').map(r => r.id);
  const finish = (result: ChatResult, seen: readonly RecordReference[]) => withReferences(result, seen, known);
  const isEn = requestLocale() === 'en';
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        config.systemPrompt.trim() || defaultChatSystemPrompt(Boolean(tools)),
        chatNavigationPrompt(),
        actionContextPrompt(context),
      ].join('\n'),
    },
    // Память разговора: без неё «а кто исполнитель?» — вопрос ни о чём.
    ...boundedHistory(opts.history ?? []).map((m): ChatMessage => ({ role: m.role, content: normalizeAssistantRecordLinks(m.content, knownRecordIds) })),
    { role: 'user', content: prompt },
  ];

  // Записи, которых ассистент касался по пути: ими ответ станет кликабельным.
  const seen: RecordReference[] = [];

  for (let iteration = 0; iteration < CHAT_MAX_ITERATIONS; iteration++) {
    const result = await provider.chat({
      messages,
      ...(tools && tools.length > 0 ? { tools } : {}),
      maxTokens: CHAT_MAX_TOKENS,
    });

    const calls = result.toolCalls ?? [];
    if (calls.length === 0) {
      return finish({ text: result.text?.trim() || (isEn ? 'Done.' : 'Готово.') }, seen);
    }

    const writes = calls.filter((c) => isWriteTool(c.name));
    if (writes.length > 0) {
      const actions: ProposedAction[] = [];
      for (const call of writes) {
        const tool = findChatTool(call.name);
        if (!tool) {
          throw new InvalidToolArgs(isEn
            ? 'The assistant proposed an unavailable action. Please try again.'
            : 'Ассистент предложил недоступное действие. Повторите запрос.');
        }
        let args = normalizeToolArguments(call.arguments, tool.inputSchema) as Record<string, unknown>;
        let details: string | undefined;
        if (call.name === 'create_record') {
          args = applyTaskShortcuts(args, prompt, context);
          args = recordCreateSchema.parse(args);
          if (args.objectTypeKey === 'task') {
            if (!(args.assigneeIds as number[]).length || !args.dueAt) {
              return finish({
                text: isEn
                  ? 'Please specify an assignee and a due date so I can prepare the task.'
                  : 'Уточните исполнителя и срок задачи, чтобы я подготовил её к созданию.',
              }, seen);
            }
            const names = new Map<number, string>();
            const users = await runChatTool('list_users', { limit: 200 }, viewer) as { users: { id: number; name: string; login: string }[] };
            for (const user of users.users) names.set(user.id, user.name || user.login);
            details = taskActionDetails(args, context, names);
          }
        }
        actions.push({ tool: call.name, title: describeAction(call.name, args), args, version: ACTION_VERSION, ...(details ? { details } : {}) });
      }
      return finish({
        text: result.text?.trim() || (isEn ? 'Please review and confirm:' : 'Проверьте и подтвердите:'),
        actions,
      }, seen);
    }

    // Записываем ход ассистента (с вызовами) в историю диалога.
    messages.push({ role: 'assistant', content: result.text ?? '', toolCalls: calls });

    // Исполняем инструменты под RBAC; ошибки отдаём модели как результат, не падаем.
    for (const call of calls) {
      const { content, references } = await runOneTool(call.name, call.arguments, viewer, context.timeZone);
      seen.push(...references);
      messages.push({ role: 'tool', content, toolCallId: call.id });
    }
  }

  // Лимит итераций исчерпан — просим провайдер дать финальный ответ без инструментов.
  const finalResult = await provider.chat({ messages, maxTokens: CHAT_MAX_TOKENS });
  return finish(
    {
      text: finalResult.text?.trim() || (isEn
        ? 'Could not complete within the allowed number of steps.'
        : 'Не удалось завершить за отведённое число шагов.'),
    },
    seen,
  );
}

/** Приложить к ответу записи и статьи БЗ, которых ассистент касался (без повторов). */
function withReferences(result: ChatResult, seen: readonly RecordReference[], known: readonly RecordReference[] = []): ChatResult {
  const candidates = mergeReferences([...seen, ...known]);
  const recordCandidateIds = candidates.filter(r => r.kind !== 'wiki').map(r => r.id);
  const text = normalizeAssistantRecordLinks(result.text, recordCandidateIds);
  const mentioned = known.filter(r => r.kind !== 'wiki' && new RegExp(`#${r.id}\\b`).test(text));
  const references = mergeReferences([...seen, ...mentioned]);
  return references.length > 0 ? { ...result, text, references } : { ...result, text };
}

/**
 * Выполнить один инструмент: строка результата — модели, записи из неё — человеку.
 *
 * Ошибку инструмента отдаём модели как обычный результат (пусть исправится и
 * попробует иначе), а не роняем разговор.
 */
async function runOneTool(
  name: string,
  args: Record<string, unknown>,
  viewer: Viewer,
  timeZone: string,
): Promise<{ content: string; references: RecordReference[] }> {
  try {
    const out = await runChatTool(name, args, viewer);
    return { content: chatToolOutput(name, out, timeZone), references: collectReferences(name, out) };
  } catch (err) {
    const message = err instanceof Error
      ? err.message
      : (requestLocale() === 'en' ? 'unknown error' : 'неизвестная ошибка');
    return { content: JSON.stringify({ error: message }), references: [] };
  }
}

/** Собрать конфиг чата: из агента (если задан) или дефолты. */
async function resolveChatConfig(agentId?: number): Promise<ChatAgentConfig> {
  /*
   * Панель AI Ask ходит без agentId — и инструменты ей теперь положены.
   *
   * Раньше их тут не было вовсе, и ассистент отвечал «доступа к вашим системам
   * у меня нет» на просьбу найти задачу. Права при этом не расширяются: каждый
   * инструмент работает под Viewer того, кто спрашивает, и видит ровно то же,
   * что человек видит глазами.
   */
  if (agentId == null) {
    return { systemPrompt: defaultChatSystemPrompt(true), provider: null, toolsEnabled: true };
  }
  const agent = await getAgent(agentId);
  if (!agent) throw Object.assign(new Error('Агент не найден'), { status: 404 });
  return {
    systemPrompt: agent.systemPrompt,
    provider: agent.provider,
    toolsEnabled: agent.toolsEnabled,
  };
}

// ─────────────────────────────────────────────────────────────────────────
// HTTP-роутер
// ─────────────────────────────────────────────────────────────────────────

// Чтение (GET список/агент) и запуск (POST run) — все авторизованные роли.
// Изменения агентов/источников (POST/PATCH/DELETE) — только owner/admin.

export const aiRouter: express.Router = express.Router();

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

const onlyAdmins = requireRole('owner', 'admin');

/** Прочитать обязательное непустое строковое поле из тела запроса. */
function readString(body: unknown, field: string): string {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    if (typeof raw === 'string') return raw.trim();
  }
  return '';
}

/** Прочитать опциональное числовое поле тела (undefined — нет или не число). */
function readNumber(body: unknown, field: string): number | undefined {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  }
  return undefined;
}

/** Прочитать опциональное строковое поле (null если отсутствует/не строка). */
function readOptionalString(body: unknown, field: string): string | null {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    if (typeof raw === 'string') {
      const v = raw.trim();
      return v.length ? v : null;
    }
  }
  return null;
}

/** Прочитать опциональную температуру (0..2) из тела; null если не задана/невалидна. */
function readTemperature(body: unknown): number | null {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>).temperature;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 2) return raw;
  }
  return null;
}

const PROVIDER_KINDS = ['openai', 'anthropic', 'openai-compatible', 'mock'] as const;
type ProviderKind = (typeof PROVIDER_KINDS)[number];

/** Прочитать провайдера из тела: валидный kind, 'mock'-маркер null, иначе null. */
function readProvider(body: unknown): string | null {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>).provider;
    if (typeof raw === 'string') {
      const v = raw.trim().toLowerCase();
      if (v.length === 0 || v === 'mock') return null; // мок = поведение по умолчанию (NULL)
      if ((PROVIDER_KINDS as readonly string[]).includes(v)) return v as ProviderKind;
    }
  }
  return null;
}

/** Прочитать булево поле из тела (null если отсутствует/не булево). */
function readBoolean(body: unknown, field: string): boolean | null {
  if (body && typeof body === 'object') {
    const raw = (body as Record<string, unknown>)[field];
    if (typeof raw === 'boolean') return raw;
  }
  return null;
}

// --- чтение (все роли) ---

aiRouter.get('/ai/agents', wrap(async (_req, res) => res.json(await listAgents())));

aiRouter.get('/ai/agents/:id', wrap(async (req, res) => {
  const agent = await getAgent(Number(req.params.id));
  if (!agent) return res.status(404).json({ error: t('Агент не найден') });
  res.json(agent);
}));

// Запуск агента: { prompt, recordId? } → { text, usedSources }. Все роли.
aiRouter.post('/ai/agents/:id/run', wrap(async (req, res) => {
  const prompt = readString(req.body, 'prompt');
  if (!prompt) return res.status(400).json({ error: t('Нужен текст запроса (prompt)') });
  const recordIdRaw = (req.body as Record<string, unknown> | undefined)?.recordId;
  const recordId = typeof recordIdRaw === 'number' && Number.isFinite(recordIdRaw) ? recordIdRaw : undefined;
  const viewer = viewerOf(req);
  res.json(await runAgent(
    Number(req.params.id),
    recordId !== undefined ? { prompt, recordId, viewer } : { prompt, viewer }
  ));
}));

/*
 * Боевой чат с инструментами: { prompt, agentId? } → { text }. Все роли.
 * Инструменты выполняются под RBAC текущего пользователя (Viewer из req.auth).
 *
 * Молчание шлюза отделено от поломки платформы. Общий обработчик прячет любую
 * пятисотку за «Внутренняя ошибка» — и правильно делает, но человеку в панели
 * это не говорит ни что случилось, ни что делать. AiUnavailableError отдаём
 * как 503 с текстом для человека; подробности (адрес шлюза, его ответ) уходят
 * в журнал, а не в браузер.
 */
aiRouter.post('/ai/chat', wrap(async (req, res) => {
  const prompt = readString(req.body, 'prompt');
  if (!prompt) return res.status(400).json({ error: t('Нужен текст запроса (prompt)') });
  const agentId = readNumber(req.body, 'agentId');
  const viewer: Viewer = viewerOf(req);

  /*
   * Разговор заводится с первого вопроса и дальше несёт беседу сам.
   *
   * Без chatId — новый разговор: человеку не надо заранее решать, «серьёзный»
   * ли у него вопрос. С chatId — продолжение, и тогда прошлые реплики уходят
   * модели как память. Чужой разговор продолжить нельзя: recentMessages и
   * запись сообщения сужены по user_id, и чужой id даёт 404.
   */
  const requestedChatId = readNumber(req.body, 'chatId');
  if (requestedChatId !== undefined && !(await ownsChat(requestedChatId, viewer.userId))) {
    return res.status(404).json({ error: t('Разговор не найден') });
  }
  const history = requestedChatId !== undefined
    ? await recentMessages(requestedChatId, viewer.userId)
    : [];

  try {
    const result = await runAiAgent(prompt, viewer, {
      ...(agentId !== undefined ? { agentId } : {}),
      context: { now: new Date(), timeZone: await datesTimeZone(viewer.userId || null), userName: req.auth?.name ?? req.auth?.login ?? '' },
      history,
    });
    // Не создаём пустую беседу и не сохраняем вопрос без ответа при сбое шлюза:
    // иначе каждое повторное нажатие оставляло в истории ещё один разговор.
    const chatId = requestedChatId ?? (await createChat(viewer.userId, prompt)).id;
    await appendUserMessage(chatId, viewer.userId, prompt);
    await appendAssistantMessage(chatId, viewer.userId, result.text, result.actions, result.references);
    res.json({ ...result, chatId });
  } catch (err) {
    if (!(err instanceof AiUnavailableError)) throw err;
    lg.error({ detail: err.detail }, 'ИИ-шлюз не ответил на запрос панели');
    res.status(err.status).json({ error: err.message });
  }
}));

// --- разговоры: список, чтение, переименование, удаление (только свои) ---

aiRouter.get('/ai/chats', wrap(async (req, res) => {
  res.json(await listChats(viewerOf(req).userId));
}));

aiRouter.get('/ai/chats/:id', wrap(async (req, res) => {
  const chat = await getChat(Number(req.params.id), viewerOf(req).userId);
  if (!chat) return res.status(404).json({ error: t('Разговор не найден') });
  res.json(chat);
}));

aiRouter.patch('/ai/chats/:id', wrap(async (req, res) => {
  const title = readString(req.body, 'title');
  if (!title) return res.status(400).json({ error: t('Нужен заголовок') });
  await renameChat(Number(req.params.id), viewerOf(req).userId, title);
  res.json({ ok: true });
}));

aiRouter.delete('/ai/chats/:id', wrap(async (req, res) => {
  await deleteChat(Number(req.params.id), viewerOf(req).userId);
  res.json({ ok: true });
}));

/*
 * Выполнить действие, которое ассистент предложил, а человек подтвердил.
 *
 * Имя инструмента приходит из ответа модели, то есть из недоверенного
 * источника: исполняем только то, что есть в наборе чата, и только под правами
 * спрашивающего — те же проверки, что в обычных маршрутах.
 */
aiRouter.post('/ai/act', wrap(async (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  const tool = readString(body, 'tool');
  if (!tool) return res.status(400).json({ error: t('Нужно имя действия (tool)') });
  if (!findChatTool(tool)) return res.status(400).json({ error: t('Такое действие недоступно: {tool}', { tool }) });
  if (tool === 'create_record' && body?.version !== ACTION_VERSION) {
    return res.status(400).json({ error: t('Это предложение создано старой версией ассистента. Повторите запрос и проверьте исполнителя и срок перед созданием.') });
  }

  const rawArgs = body?.args;
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
    ? rawArgs as Record<string, unknown>
    : {};
  const viewer: Viewer = viewerOf(req);
  const result = await runChatTool(tool, args, viewer);
  res.json({ ok: true, result: result ?? null });
}));

// --- изменения (owner/admin) ---

aiRouter.post('/ai/agents', onlyAdmins, wrap(async (req, res) => {
  const name = readString(req.body, 'name');
  if (!name) return res.status(400).json({ error: t('Нужно имя агента') });
  const systemPrompt = readString(req.body, 'systemPrompt');
  const model = readOptionalString(req.body, 'model');
  const temperature = readTemperature(req.body);
  const provider = readProvider(req.body);
  const toolsEnabled = readBoolean(req.body, 'toolsEnabled');
  res.status(201).json(await createAgent({
    name,
    systemPrompt,
    model,
    provider,
    ...(temperature !== null ? { temperature } : {}),
    ...(toolsEnabled !== null ? { toolsEnabled } : {}),
  }));
}));

aiRouter.patch('/ai/agents/:id', onlyAdmins, wrap(async (req, res) => {
  const body = req.body as Record<string, unknown> | undefined;
  const patch: AgentPatch = {};
  if (body && 'name' in body) {
    const name = readString(body, 'name');
    if (!name) return res.status(400).json({ error: t('Имя агента не может быть пустым') });
    patch.name = name;
  }
  if (body && 'systemPrompt' in body) patch.systemPrompt = readString(body, 'systemPrompt');
  if (body && 'model' in body) patch.model = readOptionalString(body, 'model');
  if (body && 'temperature' in body) {
    const temp = readTemperature(body);
    if (temp === null) return res.status(400).json({ error: t('temperature должна быть числом 0..2') });
    patch.temperature = temp;
  }
  if (body && 'provider' in body) patch.provider = readProvider(body);
  if (body && 'toolsEnabled' in body) {
    const b = readBoolean(body, 'toolsEnabled');
    if (b === null) return res.status(400).json({ error: t('toolsEnabled должно быть булевым') });
    patch.toolsEnabled = b;
  }
  const updated = await updateAgent(Number(req.params.id), patch);
  if (!updated) return res.status(404).json({ error: t('Агент не найден') });
  res.json(updated);
}));

aiRouter.delete('/ai/agents/:id', onlyAdmins, wrap(async (req, res) => {
  await deleteAgent(Number(req.params.id));
  res.json({ ok: true });
}));

aiRouter.post('/ai/agents/:id/sources', onlyAdmins, wrap(async (req, res) => {
  const title = readString(req.body, 'title');
  if (!title) return res.status(400).json({ error: t('Нужен заголовок источника') });
  const content = readString(req.body, 'content');
  res.status(201).json(await addSource(Number(req.params.id), { title, content }));
}));

aiRouter.delete('/ai/sources/:id', onlyAdmins, wrap(async (req, res) => {
  await deleteSource(Number(req.params.id));
  res.json({ ok: true });
}));
