
import { tools as mcpTools } from '../mcp/tools.js';
import type { Viewer } from '../records.js';
import { normalizeToolArguments } from './tool-arguments.js';
import { YAR_ERP_TOOLS } from './model-profiles.js';
import { chatToolOutput } from './chat-tool-output.js';
import { truncateYarToolOutput, YAR_TOOL_OUTPUT_CHARS } from './yar-adapter.js';

export const YAR_WRITE: ReadonlySet<string> = new Set(['create_record', 'update_record', 'set_status', 'add_comment', 'set_page']);

const YAR_TOOL_NAMES = new Set(YAR_ERP_TOOLS.map((t) => t.name));

export const YAR_TO_MCP: Readonly<Record<string, string>> = Object.fromEntries(
  [...YAR_TOOL_NAMES].map((name) => [name, name]),
);

export function isYarTool(name: string): boolean {
  return YAR_TOOL_NAMES.has(name);
}

export function yarToolUnavailable(name: string): Error {
  return Object.assign(new Error('Инструмент недоступен: ' + name), { status: 400 });
}

export async function runYarTool(
  name: string,
  args: Record<string, unknown>,
  viewer: Viewer,
): Promise<unknown> {
  const mcpName = YAR_TO_MCP[name];
  const tool = mcpName ? mcpTools.find((t) => t.name === mcpName) : undefined;
  if (!tool) throw yarToolUnavailable(name);
  return tool.handler(normalizeToolArguments(args, tool.inputSchema), viewer);
}

const YAKUTSK = 'Asia/Yakutsk';

export function formatYarDate(value: unknown): string | null {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
  if (typeof value === 'string' && !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(value.trim())) return null;
  const at = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: YAKUTSK,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return get('year') + '-' + get('month') + '-' + get('day') + 'T' + get('hour') + ':' + get('minute') + '+09:00';
}

const DATE_KEY = /(At|Date|Due|Start|End|Deadline)$|^(due|start|end|created|updated)/i;
const ID_KEY = /(^id$|Id$|_id$)/;

export function formatYarToolResult(value: unknown, depth = 0): unknown {
  if (depth > 8 || value == null) return value;
  if (Array.isArray(value)) return value.map((item) => formatYarToolResult(item, depth + 1));
  if (value instanceof Date) return formatYarDate(value) ?? value.toISOString();
  if (typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (DATE_KEY.test(key) && (typeof item === 'string' || item instanceof Date)) {
      out[key] = formatYarDate(item) ?? item;
      continue;
    }
    if (ID_KEY.test(key) && typeof item === 'string' && /^\d+$/.test(item)) {
      out[key] = Number(item);
      continue;
    }
    out[key] = formatYarToolResult(item, depth + 1);
  }
  return out;
}

/** Сжать результат как для обычного ассистента, но привести даты и id к формату YAR. */
export function yarToolOutput(name: string, out: unknown): string {
  const compact = chatToolOutput(name, out);
  const formatted = JSON.stringify(formatYarToolResult(JSON.parse(compact) as unknown));
  return truncateYarToolOutput(formatted, YAR_TOOL_OUTPUT_CHARS);
}
