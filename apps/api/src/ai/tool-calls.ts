// Разбор вызовов инструментов, присланных моделью текстом.
//
// Локальный шлюз не умеет function-calling: поле tool_calls у него всегда null,
// а сам вызов модель пишет в content (проверено на боевом 14.09.2026 на моделях
// main, instruct и analyst). Пока этот текст не разобран, ассистент способен
// только пересказать человеку своё намерение — «я бы поискал задачу, но не
// могу», — и на том остановиться.
//
// Форматов три, зависят от модели и от tool_choice:
//   <tool_call><function=имя><parameter=поле>значение</parameter></function>
//   <tool_call>{"name": …, "arguments": {…}}</tool_call>
//   [{"name": …, "parameters": {…}}]            — обёртки нет вовсе
//
// Разбор намеренно снисходителен: оборванная генерация и выдуманный формат —
// обычное дело, и падать из-за них нельзя. Не разобрали — считаем, что вызова
// не было, и отдаём текст человеку как есть.

/** Вызов инструмента в том виде, в каком его исполняет агент. */
export interface ParsedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ParsedContent {
  calls: ParsedToolCall[];
  /** Текст без блоков вызова — то, что имеет смысл показать человеку. */
  text: string;
}

const CALL_BLOCK = /<tool_call>([\s\S]*?)<\/tool_call>/g;
const FUNCTION_TAG = /<function=([\w.-]+)>([\s\S]*)/;
const PARAMETER_TAG = /<parameter=([\w.-]+)>([\s\S]*?)(?:<\/parameter>|$)/g;

/**
 * Вытащить вызовы инструментов из ответа модели.
 *
 * Возвращает и вызовы, и очищенный текст: показывать человеку «сейчас я вызову
 * search_records» незачем, а решать, что делать с остатком, — дело вызывающего.
 */
export function parseTextToolCalls(content: string): ParsedContent {
  const blocks = [...content.matchAll(CALL_BLOCK)];
  if (blocks.length > 0) {
    const calls = blocks
      .map((m) => parseBlock(m[1] ?? ''))
      .filter((c): c is ParsedToolCall => c !== null);
    return { calls, text: content.replace(CALL_BLOCK, '').replace(/\n{2,}/g, '\n').trim() };
  }

  const bare = parseJsonCalls(content.trim());
  if (bare.length > 0) return { calls: bare, text: '' };

  return { calls: [], text: content };
}

/** Разобрать содержимое одного блока <tool_call>: JSON или разметка с параметрами. */
function parseBlock(block: string): ParsedToolCall | null {
  const asJson = parseJsonCalls(block.trim());
  if (asJson.length > 0) return asJson[0] ?? null;

  const fn = FUNCTION_TAG.exec(block);
  if (!fn) return null;
  const name = fn[1] ?? '';
  if (!name) return null;

  const args: Record<string, unknown> = {};
  for (const p of (fn[2] ?? '').matchAll(PARAMETER_TAG)) {
    const key = p[1];
    if (key) args[key] = (p[2] ?? '').trim();
  }
  return { name, arguments: args };
}

/** Разобрать JSON-вызов или массив вызовов; всё непохожее — не вызов. */
function parseJsonCalls(text: string): ParsedToolCall[] {
  if (!text.startsWith('{') && !text.startsWith('[')) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const items = Array.isArray(parsed) ? parsed : [parsed];
  return items
    .map((item) => toCall(item))
    .filter((c): c is ParsedToolCall => c !== null);
}

/** Привести объект к вызову: имя обязательно, аргументы — arguments или parameters. */
function toCall(item: unknown): ParsedToolCall | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const obj = item as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;
  return { name, arguments: toArgs(obj.arguments ?? obj.parameters ?? obj.input) };
}

/** Аргументы бывают объектом и строкой с JSON — разворачиваем обе формы. */
function toArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}
