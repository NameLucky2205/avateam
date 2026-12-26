import { pool } from '../db.js';
import { changeAccountSetting } from '../account-settings-audit.js';

// Правила оформления записей для агентов.
//
// Агент видит только то, что ему передал сервер. Пока правила жили в головах
// людей и в CLAUDE.md на чьей-то машине, каждый новый агент заводил задачи
// «как придётся»: заголовок есть, описания, срока, приоритета и тегов нет.
// Здесь они становятся частью самой платформы: текст уезжает агенту в
// MCP `initialize` (поле instructions), а `create_record` возвращает список
// незаполненного, чтобы упущение было видно сразу, а не на разборе.
//
// Текст правится администратором в «MCP-доступ» и хранится в account_settings
// под ключом agent_rules; пока его не трогали — работает умолчание ниже.

const SETTINGS_KEY = 'agent_rules';

/** Предел длины: текст уезжает в контекст КАЖДОГО агента при каждом старте. */
export const MAX_RULES_LEN = 8000;

/** Правила по умолчанию — сняты с доски «Аудит боевого стенда · сентябрь 2026». */
export const DEFAULT_AGENT_RULES = `Правила оформления записей в AVATEAM. Обязательны для всех агентов.

1. ЗАГОЛОВОК — одно предложение о том, что именно сломано или что сделать, понятное
   без открытия карточки. Без префиксов плана вида «A1:», «B2:».

2. ОПИСАНИЕ — инструментом set_page, HTML, строго по структуре:
   <p><strong>Зона:</strong> … · <strong>важность:</strong> low|medium|high · <strong>вид:</strong> баг|стык|UX|API|Код</p>
   <h3>Шаги</h3><p>1. … 2. …</p>
   <h3>Ожидалось</h3><p>…</p>
   <h3>Фактически</h3><p>…</p>
   <h3>Улики</h3><p>маршрут API, ответ, счётчики, файл и строка — с числами</p>
   <p><em>Источник: откуда взято (жучок №, отчёт + путь к файлу, письмо)</em></p>
   «Ожидалось/Фактически» — обязательная пара, без неё задача непроверяема.
   В «Уликах» нужны числа: «4751 задача», «15–30 с», а не «медленно».

3. ПОЛЯ ЗАПИСИ при create_record:
   • data.priority — 1 срочно, 2 обычный, 3 потом;
   • data.tags — зона и вид, например ["Карточка-записи","стык"];
   • dueAt — срок ISO-8601, assigneeIds — исполнитель. Исключение — задачи раздела
     «Разработка» (data._dev): исполнителя назначают на планировании, а срок вручную
     не задают — его ставит доска (см. п. 4);
   • projectId — если задача относится к проекту.

4. МЕСТО НА ДОСКЕ. Задача раздела «Разработка» (data._dev) без карточки на доске
   не видна тем, кто планирует работу. Сразу после create_record — place_on_board
   в нужную колонку (columnId из list_boards, обычно «Бэклог» доски своего проекта).
   Пачку задач клади в том порядке, в каком они должны стоять в колонке.
   СРОК ИЗ СПРИНТА: если у доски есть дата окончания, при постановке на неё срок
   задачи становится концом спринта (23:59 последнего дня), когда он пуст или позже;
   более ранний срок остаётся. При закрытии спринта незавершённые задачи со сроком,
   равным концу старого спринта или прошедшим, получают конец нового.
   Перенос по колонкам — тем же place_on_board; исполнителей меняет set_assignees.
   ВЗЯЛ В РАБОТУ — СТАЛ ИСПОЛНИТЕЛЕМ: перевод задачи без исполнителя в «В работе»
   (set_status, перенос в колонку) назначает исполнителем того, кто перевёл, —
   и в «Разработке» тоже. Берёшь чужую задачу — сначала set_assignees.
   ЗАКРЫТАЯ ЗАДАЧА: выполненную или отменённую клади в колонку её статуса («Готово»);
   reopen: true — только если её действительно возвращают в работу.
   Нужной доски нет (например, начался новый месяц) — заведи её create_board
   в том же проекте и с тем же видом названия, что у прошлых («октябрь 2026»).

5. ОТЧЁТ О РАБОТЕ — add_comment, когда сделано: что было не так и чем это грозило
   человеку; что стало и в каких файлах; чем проверено, с числами. Последняя строка —
   подпись: «<sha10> · AVATEAM · ветка <branch> · <git-автор> · работал <модель>».
   Ссылку на коммит ставить инструментом link_commit, затраты — log_time и log_tokens.

6. СРОКИ И СДЕЛКИ. Для собственных задач по сроку — my_tasks, для видимых записей
   разных типов — list_record_deadlines, для точного диапазона по типу — list_records.
   Меняй срок и начало через update_record: dueAt/startAt, null снимает необязательную дату.
   У обычной задачи срок обязателен, срок спринта задаёт доска. Сумма сделки —
   update_record с patch.data.amount, этап — set_status, сводка — get_deal_funnel.
   Выбирай только инструменты, доступные ключу в tools/list.

7. ЧЕГО НЕ ДЕЛАТЬ: не заводить задачу с одним заголовком; не писать «исправлено»
   без указания файлов и проверки; не придумывать числа — выдуманное хуже пустого.

8. БАГИ, ДУБЛИ И ШКАЛА ПРИОРИТЕТОВ P0–P3:
   • ПОИСК ДУБЛЕЙ ДО СОЗДАНИЯ: перед созданием нового бага обязательно выполни
     search_records (и при необходимости list_records / list_bug_reports), чтобы не
     завести дубликат. Если баг уже есть — дополни его через add_comment и свяжи
     через link_records (вид duplicate), а не создавай новую карточку.
   • ОБЯЗАТЕЛЬНЫЕ ПОЛЯ БАГА (при create_record и в описании set_page):
     1) Где — компонент, страница или маршрут (data.module / «Зона»);
     2) Шаги воспроизведения — воспроизводимая последовательность (data.steps / «Шаги»);
     3) Фактический результат — что происходит на деле (data.actual / «Фактически»);
     4) Ожидаемый результат — как должно работать (data.expected / «Ожидаемый результат» / «Ожидалось»);
     5) Влияние — кого и насколько блокирует (data.impact);
     6) Доказательство — лог, скриншот через attach_file, ответ API или тест (data.evidence / «Улики»);
     7) Критерий готовности — проверяемое условие закрытия бага (data.acceptance).
     При создании бага через create_record сервер отклонит запись без шагов
     воспроизведения (data.steps / «Шаги») и ожидаемого результата (data.expected / «Ожидаемый результат»).
   • ЕДИНАЯ ШКАЛА ПРИОРИТЕТОВ P0–P3 (соответствие data.priority):
     – P0 (критический, data.priority = 1): простой сервиса, потеря данных, уязвимость
       безопасности, блокер всей команды — чинить немедленно;
     – P1 (высокий, data.priority = 1): сломан ключевой сценарий без обходного пути —
       в работу вне очереди / текущий спринт;
     – P2 (средний, data.priority = 2): баг с обходным путём или заметное неудобство —
       в плановую очередь;
     – P3 (низкий, data.priority = 3): косметика, мелкие дефекты UX/текстов — по наличию окна.`;

export interface AgentRules {
  /** Отдавать ли правила агентам в MCP initialize. */
  enabled: boolean;
  text: string;
  updatedAt: string | null;
}

/** Значения полей записи, по которым считается полнота оформления. */
export interface FormattingInput {
  objectTypeKey: string;
  dueAt?: unknown;
  assigneeIds?: unknown;
  data?: Record<string, unknown>;
  hasPage?: boolean;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

/** Непустая строка после обрезки, иначе null. */
function cleanText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, MAX_RULES_LEN) : null;
}

/**
 * Значение настройки (или его отсутствие) → правила. Настройка приходит из базы
 * и правится человеком, поэтому любое её содержимое считается недоверенным:
 * мусор не должен лишать агентов правил — при нём работает умолчание.
 */
export function mergeAgentRules(raw: unknown): AgentRules {
  const stored = asRecord(raw);
  return {
    // Правила действуют для каждого нового агента сами: выключение — явный шаг.
    enabled: stored?.enabled === false ? false : true,
    text: cleanText(stored?.text) ?? DEFAULT_AGENT_RULES,
    updatedAt: typeof stored?.updatedAt === 'string' ? stored.updatedAt : null,
  };
}

/** Правила аккаунта: настройка agent_rules, при её отсутствии — умолчание. */
export async function getAgentRules(acc: number): Promise<AgentRules> {
  const row = (
    await pool.query('SELECT value FROM account_settings WHERE account_id = $1 AND key = $2', [acc, SETTINGS_KEY])
  ).rows[0] as { value: unknown } | undefined;
  return mergeAgentRules(row?.value);
}

/**
 * Сохранить правила аккаунта. Патч частичный: меняют то галочку, то текст.
 * Пустой текст означает возврат к умолчанию — так его можно сбросить, не зная
 * исходного текста наизусть.
 */
export async function saveAgentRules(
  acc: number,
  patch: { enabled?: unknown; text?: unknown }
): Promise<AgentRules> {
  return changeAccountSetting(acc, SETTINGS_KEY, (before) => {
    const current = mergeAgentRules(before);
    return {
      enabled: patch.enabled === undefined ? current.enabled : patch.enabled !== false,
      text: patch.text === undefined ? current.text : cleanText(patch.text) ?? DEFAULT_AGENT_RULES,
      updatedAt: new Date().toISOString(),
    };
  });
}

const PRIORITY_VALUES = [1, 2, 3];

/**
 * Чего не хватает записи до оформленной. Не запрет, а подсказка: список
 * возвращается агенту в ответе create_record, чтобы он дозаполнил сам.
 *
 * Срок и исполнитель не спрашиваются в разделе «Разработка» (data._dev) и у
 * не-задач: там это противоречило бы решению владельца от 10.09.2026 —
 * в бэклог пишут мысль, а исполнителя назначают на планировании. Срок такой
 * задачи берётся из спринта при постановке на доску (решение от 16.10.2026,
 * №60681, dev/sprint-due.ts).
 */
export function formattingTodo(input: FormattingInput): string[] {
  const data = input.data ?? {};
  const todo: string[] = [];

  if (!input.hasPage) {
    todo.push('описание: set_page с разделами Шаги / Ожидалось / Фактически / Улики / Источник');
  }
  if (!PRIORITY_VALUES.includes(Number(data.priority))) {
    todo.push('приоритет: data.priority — 1 срочно, 2 обычный, 3 потом');
  }
  if (!Array.isArray(data.tags) || data.tags.length === 0) {
    todo.push('теги: data.tags — зона и вид, например ["Карточка-записи","стык"]');
  }

  const isTask = input.objectTypeKey === 'task';
  const isDev = data._dev === true;
  if (isTask && !isDev) {
    if (!input.dueAt) todo.push('срок: dueAt в ISO-8601');
    if (!Array.isArray(input.assigneeIds) || input.assigneeIds.length === 0) {
      todo.push('исполнитель: assigneeIds');
    }
  }
  // Задача «Разработки» живёт на доске: пока карточки нет, задача не видна
  // тем, кто планирует работу, — так и остались вне доски задачи 60188–60205.
  // Созданная запись на доске быть не может по определению, поэтому пункт
  // безусловный: это подсказка следующего шага, а не проверка состояния.
  if (isTask && isDev) {
    todo.push('место на доске: place_on_board в колонку (columnId — из list_boards); срок задачи возьмётся из спринта доски');
  }
  return todo;
}

// ─── Серверная проверка создания багов (Milestone #25, #322) ──────────────────

const BUG_MARKER_RE = /^(?:bug|баг|defect|дефект)$/i;

function nonEmptyText(raw: unknown): boolean {
  if (typeof raw === 'string') return raw.trim().length > 0;
  if (Array.isArray(raw)) {
    return raw.some((item) => typeof item === 'string' && item.trim().length > 0);
  }
  return false;
}

/**
 * Определить, создаётся ли запись-баг (по типу объекта, флагу, виду/категории
 * или тегу «баг»/«bug»). Обычные задачи и сделки под эту проверку не попадают.
 */
export function isBugRecordCreation(input: {
  objectTypeKey: string;
  data?: Record<string, unknown>;
}): boolean {
  if (BUG_MARKER_RE.test(input.objectTypeKey.trim())) return true;
  const data = input.data ?? {};
  if (data.isBug === true || data.is_bug === true) return true;

  for (const key of ['kind', 'type', 'category', 'issueType', 'вид']) {
    const val = data[key];
    if (typeof val === 'string' && BUG_MARKER_RE.test(val.trim())) return true;
  }

  if (Array.isArray(data.tags)) {
    for (const tag of data.tags) {
      if (typeof tag === 'string' && BUG_MARKER_RE.test(tag.trim())) return true;
    }
  }
  return false;
}

const KNOWN_SECTION_HEADING_RE =
  /^(?:#{1,6}\s*)?(?:где|зона|шаги(?:\s+воспроизведения)?|steps(?:\s+to\s+reproduce)?|фактически|фактический\s+результат|actual(?:\s+result)?|ожидалось|ожидаемый\s+результат|expected(?:\s+result)?|влияние|impact|улики|доказательство|доказательства|evidence|критерий\s+готовности|acceptance(?:\s+criteria)?|источник)\s*[:\-–—]?\s*$/i;

/** Разбить текст/HTML на очищенные строки для поиска разделов «Шаги» и «Ожидаемый результат». */
function textLines(raw: string): string[] {
  return raw
    .replace(/<\/(?:p|div|li|h[1-6]|tr|br)\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0);
}

/** Есть ли в тексте раздел с нужным заголовком и непустым содержимым (не пустой заголовок подряд). */
function hasSectionContent(texts: readonly string[], headingRe: RegExp): boolean {
  for (const raw of texts) {
    const lines = textLines(raw);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const m = headingRe.exec(line);
      if (!m) continue;
      // Содержимое может идти на той же строке после двоеточия/тире…
      const rest = line.slice(m[0].length).replace(/^[\s:–—-]+/, '').trim();
      if (rest.length > 0) return true;
      // …или на следующей непустой строке, если она не является следующим заголовком раздела.
      const next = lines[i + 1];
      if (next && !KNOWN_SECTION_HEADING_RE.test(next)) return true;
    }
  }
  return false;
}

const STEPS_HEADING_RE = /^(?:#{1,6}\s*)?(?:шаги(?:\s+воспроизведения)?|steps(?:\s+to\s+reproduce)?)(?:\s*[:\-–—]|\s*$)/i;
const EXPECTED_HEADING_RE = /^(?:#{1,6}\s*)?(?:ожидаемый\s+результат|ожидалось|expected(?:\s+result)?)(?:\s*[:\-–—]|\s*$)/i;

const STEPS_DATA_KEYS = [
  'steps', 'reproductionSteps', 'reproSteps', 'stepsToReproduce',
  'Шаги', 'шаги', 'Шаги воспроизведения',
] as const;

const EXPECTED_DATA_KEYS = [
  'expected', 'expectedResult', 'expected_result',
  'Ожидаемый результат', 'ожидаемый результат', 'Ожидалось', 'ожидалось',
] as const;

const TEXT_BODY_KEYS = ['description', 'body', 'content', 'details'] as const;

export type BugValidationResult =
  | { ok: true }
  | { ok: false; missing: Array<'steps' | 'expected'>; message: string };

/**
 * Проверить обязательные поля при создании бага через create_record:
 * шаги воспроизведения (steps / «Шаги») и ожидаемый результат (expected / «Ожидаемый результат»).
 * Для не-багов всегда возвращает `{ ok: true }`.
 */
export function validateBugCreation(input: {
  objectTypeKey: string;
  data?: Record<string, unknown>;
}): BugValidationResult {
  if (!isBugRecordCreation(input)) return { ok: true };

  const data = input.data ?? {};
  const bodyTexts = TEXT_BODY_KEYS
    .map((k) => data[k])
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  const hasSteps =
    STEPS_DATA_KEYS.some((k) => nonEmptyText(data[k]))
    || hasSectionContent(bodyTexts, STEPS_HEADING_RE);

  const hasExpected =
    EXPECTED_DATA_KEYS.some((k) => nonEmptyText(data[k]))
    || hasSectionContent(bodyTexts, EXPECTED_HEADING_RE);

  const missing: Array<'steps' | 'expected'> = [];
  if (!hasSteps) missing.push('steps');
  if (!hasExpected) missing.push('expected');

  if (missing.length === 0) return { ok: true };

  if (missing.length === 2) {
    return {
      ok: false,
      missing,
      message:
        'Нельзя создать баг без обязательных полей: «Шаги воспроизведения» (data.steps или раздел «Шаги») '
        + 'и «Ожидаемый результат» (data.expected или раздел «Ожидаемый результат»). '
        + 'Сначала проверьте дубли через search_records, затем заполните поля бага.',
    };
  }
  if (missing[0] === 'steps') {
    return {
      ok: false,
      missing,
      message:
        'Нельзя создать баг без обязательного поля «Шаги воспроизведения» '
        + '(укажите data.steps или раздел «Шаги» в описании).',
    };
  }
  return {
    ok: false,
    missing,
    message:
      'Нельзя создать баг без обязательного поля «Ожидаемый результат» '
      + '(укажите data.expected или раздел «Ожидаемый результат» / «Ожидалось» в описании).',
  };
}
