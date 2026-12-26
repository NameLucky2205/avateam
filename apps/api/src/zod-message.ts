import { z } from 'zod';
import { t } from '@avateam/shared';

/**
 * Человеческое сообщение об ошибке проверки данных.
 *
 * zod отдаёт issues по-английски и про типы: «Required», «Invalid datetime»,
 * «Expected string, received undefined». Наружу это уходило одной строкой
 * «Ошибка валидации», а подробности видел только тот, кто открыл ответ целиком.
 * В итоге запрос без обязательного параметра не называл параметр, а неверная
 * дата не объясняла, какой формат нужен.
 *
 * Здесь issues сворачиваются в одну фразу на языке текущего запроса, которая
 * называет поля и говорит, что с ними не так. `details` в ответе остаются —
 * они для разработчика (и также локализуются через localizeZodIssues).
 */

/** Путь к полю в человеческом виде: `data.dueAt` вместо ['data','dueAt']. */
function fieldPath(issue: z.ZodIssue): string {
  const path = issue.path.filter((p) => p !== '').join('.');
  return path || t('тело запроса');
}

const uniq = (values: readonly string[]): string[] => [...new Set(values)];

/** Ожидаемый формат — для тех проверок, где формат и есть суть ошибки. */
function formatHint(validation: unknown): string {
  if (validation === 'datetime') return t('нужен полный момент времени, например 2026-09-01T00:00:00Z');
  if (validation === 'email') return t('нужен адрес вида user@example.com');
  if (validation === 'url') return t('нужен адрес вида https://example.com');
  if (validation === 'uuid' || validation === 'guid') return t('нужен uuid');
  if (validation === 'regex') return t('значение не подходит по формату');
  return t('неверный формат');
}

/** В Zod 4 у invalid_type нет поля received: отсутствие поля определяем по input или тексту. */
function isMissingIssue(issue: z.ZodIssue): boolean {
  if (issue.code !== 'invalid_type') return false;
  if ('input' in issue && issue.input === undefined) return true;
  return /\breceived undefined$/.test(issue.message);
}

function localizeIssue(issue: z.ZodIssue): z.ZodIssue {
  const message = t(issue.message);
  if (issue.code === 'invalid_union' && Array.isArray(issue.errors)) {
    return {
      ...issue,
      message,
      errors: issue.errors.map((branch) => branch.map((sub) => localizeIssue(sub as z.ZodIssue))),
    } as z.ZodIssue;
  }
  return { ...issue, message } as z.ZodIssue;
}

/** Return a new immutable array of Zod issues with localized `message` strings. */
export function localizeZodIssues(issues: readonly z.ZodIssue[]): z.ZodIssue[] {
  return issues.map(localizeIssue);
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
      other.push(t('{field}: допустимые значения — {options}', { field, options: options.join(', ') }));
      continue;
    }
    if (issue.code === 'unrecognized_keys') {
      other.push(t('лишние поля: {keys}', { keys: issue.keys.join(', ') }));
      continue;
    }
    other.push(`${field}: ${t(issue.message)}`);
  }

  const parts: string[] = [];
  if (missing.length) parts.push(t('не заполнено: {fields}', { fields: uniq(missing).join(', ') }));
  for (const [hint, fields] of badFormat) parts.push(`${uniq(fields).join(', ')} — ${hint}`);
  if (other.length) parts.push(...uniq(other));

  return parts.length
    ? t('Запрос не принят: {parts}', { parts: parts.join('; ') })
    : t('Ошибка валидации');
}
