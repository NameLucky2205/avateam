import { z } from 'zod';

/**
 * Человеческое сообщение об ошибке проверки данных.
 *
 * zod отдаёт issues по-английски и про типы: «Required», «Invalid datetime»,
 * «Expected string, received undefined». Наружу это уходило одной строкой
 * «Ошибка валидации», а подробности видел только тот, кто открыл ответ целиком.
 * В итоге запрос без обязательного параметра не называл параметр, а неверная
 * дата не объясняла, какой формат нужен.
 *
 * Здесь issues сворачиваются в одну русскую фразу, которая называет поля и
 * говорит, что с ними не так. `details` в ответе остаются — они для разработчика.
 */

/** Путь к полю в человеческом виде: `data.dueAt` вместо ['data','dueAt']. */
function fieldPath(issue: z.ZodIssue): string {
  const path = issue.path.filter((p) => p !== '').join('.');
  return path || 'тело запроса';
}

const uniq = (values: readonly string[]): string[] => [...new Set(values)];

/** Ожидаемый формат — для тех проверок, где формат и есть суть ошибки. */
function formatHint(validation: unknown): string {
  if (validation === 'datetime') return 'нужен полный момент времени, например 2026-09-01T00:00:00Z';
  if (validation === 'email') return 'нужен адрес вида user@example.com';
  if (validation === 'url') return 'нужен адрес вида https://example.com';
  if (validation === 'uuid' || validation === 'guid') return 'нужен uuid';
  if (validation === 'regex') return 'значение не подходит по формату';
  return 'неверный формат';
}

/** В Zod 4 у invalid_type нет поля received: отсутствие поля определяем по input или тексту. */
function isMissingIssue(issue: z.ZodIssue): boolean {
  if (issue.code !== 'invalid_type') return false;
  if ('input' in issue && issue.input === undefined) return true;
  return /\breceived undefined$/.test(issue.message);
}

export function zodMessage(err: z.ZodError): string {
  const missing: string[] = [];
  const badFormat = new Map<string, string[]>();
  const other: string[] = [];

  for (const issue of err.issues) {
    const field = fieldPath(issue);
    if (isMissingIssue(issue)) {
      missing.push(field);
      continue;
    }
    if (issue.code === 'invalid_format') {
      const hint = formatHint(issue.format);
      badFormat.set(hint, [...(badFormat.get(hint) ?? []), field]);
      continue;
    }
    if (issue.code === 'invalid_value') {
      const options = issue.values ?? [];
      other.push(`${field}: допустимые значения — ${options.join(', ')}`);
      continue;
    }
    if (issue.code === 'unrecognized_keys') {
      other.push(`лишние поля: ${issue.keys.join(', ')}`);
      continue;
    }
    other.push(`${field}: ${issue.message}`);
  }

  const parts: string[] = [];
  if (missing.length) parts.push(`не заполнено: ${uniq(missing).join(', ')}`);
  for (const [hint, fields] of badFormat) parts.push(`${uniq(fields).join(', ')} — ${hint}`);
  if (other.length) parts.push(...uniq(other));

  return parts.length ? `Запрос не принят: ${parts.join('; ')}` : 'Ошибка валидации';
}
