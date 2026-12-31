// Разбор вызовов инструментов, присланных моделью текстом.
//
// Локальный шлюз не умеет function-calling: поле tool_calls у него всегда null,
// а сам вызов модель пишет в content (проверено на боевом 14.09.2026 на моделях
// main, instruct и analyst). Пока этот текст не разобран, ассистент способен
// только рассказать, что собирался сделать.
//
// Форматы:
//   <tool_call><function=имя><parameter=поле>значение</parameter></function></tool_call>
//   <function=имя><parameter=поле>значение</parameter></function> — qwen3_coder без обёртки
//   <tool_call>{"name": …, "arguments": {…}}</tool_call>
//   [{"name": …, "parameters": {…}}]            — обёртки нет вовсе
//
// Разбор намеренно снисходителен: оборванная генерация — обычное дело, падать нельзя.

/** Вызов инструмента в том виде, в каком его исполняет агент. */
export interface ParsedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ParsedContent {
  calls: ParsedToolCall[];
  /** Текст без блоков вызова — то, что можно показать человеку. */
  text: string;
}

export interface ToolSchemaRef {
  name: string;
  parameters?: unknown;
}

const CLOSED_CALL = /<tool_call>[\s\S]*?<\/tool_call>/;
const CALL_BLOCK = /<tool_call>([\s\S]*?)<\/tool_call>|<tool_call>\s*(<function=[\w.-]+>[\s\S]*?<\/function>)\s*|<function=[\w.-]+>(?:(?!<function=|<tool_call>)[\s\S])*?(?:<\/function>|(?=<function=|<tool_call>)|$)/g;
const FUNCTION_TAG = /<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|(?=<function=[\w.-]+>)|$)/g;
const PARAMETER_TAG = /<parameter=([\w.-]+)>([\s\S]*?)(?:<\/parameter>|(?=<parameter=[\w.-]+>)|$)/g;

/**
 * Вытащить вызовы инструментов из ответа модели.
 *
 * Возвращает и вызовы, и очищенный текст. Если переданы схемы инструментов,
 * значения XML-параметров приводятся к типам схемы; без схемы остаются строками.
 */
export function parseTextToolCalls(content: string, tools?: readonly ToolSchemaRef[]): ParsedContent {
  // JSON-вызов может содержать текст <function=...> внутри строкового аргумента.
  if (!content.trim().startsWith('<')) {
    const bare = parseJsonCalls(content.trim());
    if (bare.length > 0) return { calls: bare, text: '' };
  }

  const calls: ParsedToolCall[] = [];
  let text = '';
  let end = 0;
  for (const m of content.matchAll(CALL_BLOCK)) {
    const wrapped = CLOSED_CALL.test(m[0]) && m[0].startsWith('<tool_call>');
    const block = wrapped ? (m[1] ?? '') : m[2] !== undefined ? m[2] : m[0];
    const parsed = parseBlock(block, tools);
    if (parsed.length === 0 && !wrapped) continue;
    calls.push(...parsed);
    text += content.slice(end, m.index);
    end = m.index + m[0].length;
  }
  if (end > 0) {
    text += content.slice(end);
    return { calls, text: text.replace(/\n{2,}/g, '\n').trim() };
  }

  return { calls: [], text: content };
}

/** Разобрать содержимое блока <tool_call>: JSON или один/несколько XML-вызовов. */
function parseBlock(block: string, tools?: readonly ToolSchemaRef[]): ParsedToolCall[] {
  const asJson = parseJsonCalls(block.trim());
  if (asJson.length > 0) return [asJson[0]!];

  const calls: ParsedToolCall[] = [];
  for (const fn of block.matchAll(FUNCTION_TAG)) {
    const name = fn[1] ?? '';
    if (!name) continue;
    const args: Record<string, unknown> = {};
    for (const p of (fn[2] ?? '').matchAll(PARAMETER_TAG)) {
      const key = p[1];
      if (key) {
        const value = coerceParameter(name, key, (p[2] ?? '').trim(), tools);
        Object.defineProperty(args, key, { value, enumerable: true, writable: true, configurable: true });
      }
    }
    calls.push({ name, arguments: args });
  }
  return calls;
}

type FieldSchema = {
  type?: string | string[];
  anyOf?: FieldSchema[];
  oneOf?: FieldSchema[];
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function fieldTypes(schema: unknown): string[] {
  if (!isRecord(schema)) return [];
  const s = schema as FieldSchema;
  const own = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  const variants = [...(Array.isArray(s.anyOf) ? s.anyOf : []), ...(Array.isArray(s.oneOf) ? s.oneOf : [])];
  return [...new Set([...own, ...variants.flatMap(fieldTypes)])];
}

/** Значение XML-параметра приходит текстом. Тип берём только из схемы инструмента. */
function coerceParameter(toolName: string, key: string, raw: string, tools?: readonly ToolSchemaRef[]): unknown {
  const params = tools?.find((t) => t.name === toolName)?.parameters;
  if (!isRecord(params) || !isRecord(params.properties)) return raw;
  if (!Object.prototype.hasOwnProperty.call(params.properties, key)) return raw;
  const types = fieldTypes(params.properties[key]);
  if (types.length === 0) return raw;

  if (types.includes('null') && raw === 'null') return null;
  if (types.includes('string') && types.every((t) => t === 'string' || t === 'null')) return raw;

  if (types.includes('integer') || types.includes('number')) {
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
      const n = Number(raw);
      if (Number.isFinite(n)) {
        if (types.includes('number')) return n;
        if (Number.isSafeInteger(n)) return n;
      }
    }
  }
  if (types.includes('boolean') && (raw === 'true' || raw === 'false')) return raw === 'true';
  if (types.includes('object') || types.includes('array')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (types.includes('array') && Array.isArray(parsed)) return parsed;
      if (types.includes('object') && isRecord(parsed)) return parsed;
    } catch {
      return raw;
    }
  }
  return raw;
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
