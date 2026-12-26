import { InvalidToolArgs } from '../mcp/args.js';

/** XML gateways encode every parameter as text. Decode only schema-declared types. */
export function normalizeToolArguments(value: unknown, schema: unknown, path = 'аргументы'): unknown {
  if (!schema || typeof schema !== 'object') return value;
  const s = schema as { type?: string | string[]; properties?: Record<string, unknown>; items?: unknown };
  const types = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  let decoded = value;
  if (typeof value === 'string' && !types.includes('string') && types.some(t => ['object', 'array', 'number', 'integer', 'boolean'].includes(t))) {
    try { decoded = JSON.parse(value); }
    catch { throw new InvalidToolArgs(`Не удалось разобрать поле «${path}». Повторите запрос ассистенту.`); }
  }
  if (decoded == null) return decoded; // Nullability and required fields belong to the domain schema.
  const valid = !types.length || types.some(t => t === 'array' ? Array.isArray(decoded)
    : t === 'object' ? typeof decoded === 'object' && !Array.isArray(decoded)
    : t === 'integer' ? Number.isInteger(decoded)
    : typeof decoded === t);
  if (!valid) throw new InvalidToolArgs(`Неверный формат поля «${path}». Повторите запрос ассистенту.`);
  if (Array.isArray(decoded)) return decoded.map((v, i) => normalizeToolArguments(v, s.items, `${path}[${i}]`));
  if (types.includes('object') && typeof decoded === 'object') {
    return Object.fromEntries(Object.entries(decoded).map(([k, v]) =>
      [k, normalizeToolArguments(v, s.properties?.[k], k)]));
  }
  return decoded;
}
