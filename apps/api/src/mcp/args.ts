import { t } from '@avateam/shared';
// Описание MCP-инструмента и разбор его аргументов.
//
// Аргументы приходят от внешней модели — это недоверенный ввод, и разбирать его
// нужно одинаково в каждом инструменте: иначе один проверяет id, а соседний
// принимает строку и роняет запрос драйвером базы. Вынесено из tools.ts, когда
// инструментов стало два файла, — чтобы проверки не разошлись копиями.

/** Минимальная JSON Schema (черновик 2020-12) для описания входа инструмента. */
export interface JsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  handler: (args: unknown, viewer: import('../records.js').Viewer) => Promise<unknown>;
}

export interface ToolErrorDetails {
  code?: string;
  missing?: string[];
  hint?: string;
  allowed?: string[];
}

/** Ошибка неверных аргументов инструмента → маппится в JSON-RPC -32602. */
export class InvalidToolArgs extends Error {
  readonly invalidParams = true;
  readonly status = 400;
  readonly details?: ToolErrorDetails;
  constructor(message: string, details?: ToolErrorDetails) {
    super(message);
    this.name = 'InvalidToolArgs';
    this.details = details;
  }
}

export function asObject(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new InvalidToolArgs('Аргументы должны быть объектом', {
      code: 'invalid_args',
      hint: 'Передайте JSON-объект arguments согласно inputSchema инструмента.',
    });
  }
  return args as Record<string, unknown>;
}

export function requireString(obj: Record<string, unknown>, field: string): string {
  const raw = obj[field];
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new InvalidToolArgs(t('Поле "{v0}" обязательно и должно быть непустой строкой', { v0: field }), {
      code: 'missing_field',
      missing: [field],
      hint: t('Передайте непустую строку в поле "{v0}".', { v0: field }),
    });
  }
  return raw.trim();
}

export function optionalString(obj: Record<string, unknown>, field: string): string | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new InvalidToolArgs(t('Поле "{v0}" должно быть строкой', { v0: field }));
  return raw;
}

export function requireId(obj: Record<string, unknown>, field: string): number {
  const raw = obj[field];
  const id = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isInteger(id) || id <= 0) {
    throw new InvalidToolArgs(t('Поле "{v0}" должно быть положительным целым id', { v0: field }));
  }
  return id;
}

/** Необязательный id: undefined, если поля нет; мусор — ошибка, а не пропуск. */
export function optionalId(obj: Record<string, unknown>, field: string): number | undefined {
  if (obj[field] === undefined || obj[field] === null) return undefined;
  return requireId(obj, field);
}

/**
 * Список id. Пустой массив — законное значение (снять всех исполнителей),
 * поэтому отличается от отсутствия поля: undefined значит «не трогать».
 */
export function optionalIdList(obj: Record<string, unknown>, field: string): number[] | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw new InvalidToolArgs(t('Поле "{v0}" должно быть массивом id', { v0: field }));
  return raw.map((v, i) => {
    const id = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    if (!Number.isInteger(id) || id <= 0) {
      throw new InvalidToolArgs(t('Элемент {v0} поля "{v1}" должен быть положительным целым id', { v0: i, v1: field }));
    }
    return id;
  });
}

export function optionalNumber(obj: Record<string, unknown>, field: string): number | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n)) throw new InvalidToolArgs(t('Поле "{v0}" должно быть числом', { v0: field }));
  return n;
}

/** Необязательный флаг: строка «true» — не флаг, а ошибка модели, о ней говорим. */
export function optionalBoolean(obj: Record<string, unknown>, field: string): boolean | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'boolean') throw new InvalidToolArgs(t('Поле "{v0}" должно быть true или false', { v0: field }));
  return raw;
}

export function optionalLimit(
  obj: Record<string, unknown>, field: string, def: number, max: number
): number {
  const raw = obj[field];
  if (raw === undefined || raw === null) return def;
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new InvalidToolArgs(t('Поле "{v0}" должно быть положительным числом', { v0: field }));
  return Math.min(Math.trunc(n), max);
}

export function optionalRecord(
  obj: Record<string, unknown>, field: string
): Record<string, unknown> | undefined {
  const raw = obj[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InvalidToolArgs(t('Поле "{v0}" должно быть объектом', { v0: field }));
  }
  return raw as Record<string, unknown>;
}

/** Значение из перечня; чужое значение — ошибка со списком допустимых. */
export function optionalEnum<T extends string>(
  obj: Record<string, unknown>, field: string, values: readonly T[],
): T | undefined {
  const raw = optionalString(obj, field);
  if (raw === undefined) return undefined;
  if (!(values as readonly string[]).includes(raw)) {
    throw new InvalidToolArgs(t('Поле "{v0}" — одно из: {v1}', { v0: field, v1: values.join(', ') }));
  }
  return raw as T;
}

/** Момент времени ISO-8601 (или дата ГГГГ-ММ-ДД); мусор — ошибка, а не «без фильтра». */
export function optionalIsoDate(obj: Record<string, unknown>, field: string): string | undefined {
  const raw = optionalString(obj, field);
  if (raw === undefined || !raw.trim()) return undefined;
  const at = new Date(raw.trim());
  if (Number.isNaN(at.getTime())) throw new InvalidToolArgs(t('Поле "{v0}" должно быть датой ISO-8601', { v0: field }));
  return at.toISOString();
}

export const NOT_FOUND = (entity: string): Error =>
  Object.assign(new Error(t('{v0} не найдена', { v0: entity })), { status: 404 });

export const FORBIDDEN = (msg: string): Error => Object.assign(new Error(msg), { status: 403 });
