import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { registerLocaleCatalog, setLocaleProvider } from '@avateam/shared';
import { EN_CATALOG } from '@avateam/shared/i18n/en';
import { requestLocale, runWithLocale } from './client-locale.js';
import { localizeZodIssues, zodMessage } from './zod-message.js';

const failure = (schema: z.ZodTypeAny, value: unknown): z.ZodError => {
  const res = schema.safeParse(value);
  if (res.success) throw new Error('ожидалась ошибка проверки');
  return res.error;
};

beforeAll(() => {
  registerLocaleCatalog('en', EN_CATALOG);
  setLocaleProvider(() => requestLocale());
});

afterAll(() => {
  setLocaleProvider(null);
});

describe('zodMessage (ru)', () => {
  test('пропущенные обязательные поля названы поимённо', () => {
    const schema = z.object({ from: z.string(), to: z.string() });
    expect(zodMessage(failure(schema, {}))).toBe('Запрос не принят: не заполнено: from, to');
  });

  test('неверная дата объясняет нужный формат', () => {
    const schema = z.object({ from: z.string().datetime() });
    expect(zodMessage(failure(schema, { from: '2026-09-01' })))
      .toBe('Запрос не принят: from — нужен полный момент времени, например 2026-09-01T00:00:00Z');
  });

  test('поля с одинаковой бедой собираются в одну фразу', () => {
    const schema = z.object({ from: z.string().datetime(), to: z.string().datetime() });
    expect(zodMessage(failure(schema, { from: '2026-09-01', to: '2026-09-30' })))
      .toContain('from, to — нужен полный момент времени');
  });

  test('адрес почты назван адресом, а не «invalid string»', () => {
    const schema = z.object({ email: z.string().email() });
    expect(zodMessage(failure(schema, { email: 'нет' })))
      .toBe('Запрос не принят: email — нужен адрес вида user@example.com');
  });

  test('вложенное поле показывается путём', () => {
    const schema = z.object({ data: z.object({ dueAt: z.string() }) });
    expect(zodMessage(failure(schema, { data: {} }))).toBe('Запрос не принят: не заполнено: data.dueAt');
  });

  test('неверное значение перечисления показывает допустимые', () => {
    const schema = z.object({ kind: z.enum(['rel', 'depends', 'blocks']) });
    expect(zodMessage(failure(schema, { kind: 'related' })))
      .toBe('Запрос не принят: kind: допустимые значения — rel, depends, blocks');
  });

  test('лишние поля названы лишними', () => {
    const schema = z.object({ a: z.string() }).strict();
    expect(zodMessage(failure(schema, { a: 'x', b: 1 }))).toContain('лишние поля: b');
  });

  test('пропущенное и кривое в одном запросе перечисляются вместе', () => {
    const schema = z.object({ from: z.string(), email: z.string().email() });
    const msg = zodMessage(failure(schema, { email: 'нет' }));
    expect(msg).toContain('не заполнено: from');
    expect(msg).toContain('email — нужен адрес');
  });
});

describe('zodMessage & localizeZodIssues (en)', () => {
  test('translates missing required fields', () => {
    const schema = z.object({ from: z.string(), to: z.string() });
    const msg = runWithLocale('en', () => zodMessage(failure(schema, {})));
    expect(msg).toBe('Invalid request: missing required fields: from, to');
  });

  test('translates datetime, email, url, uuid, and regex format hints', () => {
    expect(runWithLocale('en', () => zodMessage(failure(z.object({ at: z.string().datetime() }), { at: 'bad' }))))
      .toBe('Invalid request: at — expected a full ISO timestamp, e.g. 2026-09-01T00:00:00Z');
    expect(runWithLocale('en', () => zodMessage(failure(z.object({ email: z.string().email() }), { email: 'bad' }))))
      .toBe('Invalid request: email — expected an email address like user@example.com');
    expect(runWithLocale('en', () => zodMessage(failure(z.object({ site: z.string().url() }), { site: 'bad' }))))
      .toBe('Invalid request: site — expected a URL like https://example.com');
    expect(runWithLocale('en', () => zodMessage(failure(z.object({ id: z.string().uuid() }), { id: 'bad' }))))
      .toBe('Invalid request: id — expected a valid UUID');
    expect(runWithLocale('en', () => zodMessage(failure(z.object({ slug: z.string().regex(/^[a-z]+$/) }), { slug: '123' }))))
      .toBe('Invalid request: slug — invalid format');
  });

  test('translates enum values, unrecognized keys, and root body path', () => {
    const enumSchema = z.object({ kind: z.enum(['rel', 'depends', 'blocks']) });
    expect(runWithLocale('en', () => zodMessage(failure(enumSchema, { kind: 'related' }))))
      .toBe('Invalid request: kind: allowed values are rel, depends, blocks');

    const strictSchema = z.object({ a: z.string() }).strict();
    expect(runWithLocale('en', () => zodMessage(failure(strictSchema, { a: 'x', b: 1 }))))
      .toBe('Invalid request: unexpected fields: b');

    const rootSchema = z.object({ name: z.string().optional() }).refine(() => false, 'Укажите данные, которые нужно изменить');
    expect(runWithLocale('en', () => zodMessage(failure(rootSchema, {}))))
      .toBe('Invalid request: request body: Specify at least one field to update');
  });

  test('translates custom Russian issue messages in both zodMessage and localizeZodIssues without mutating input', () => {
    const schema = z.object({
      name: z.string().min(1, 'Укажите имя'),
      phone: z.string().max(50, 'Телефон должен быть не длиннее 50 символов'),
    });
    const err = failure(schema, { name: '', phone: 'x'.repeat(51) });
    const originalMessages = err.issues.map((i) => i.message);

    const localized = runWithLocale('en', () => ({
      summary: zodMessage(err),
      issues: localizeZodIssues(err.issues),
    }));

    expect(localized.summary).toBe('Invalid request: name: Enter your first name; phone: Phone must be 50 characters or fewer');
    expect(localized.issues.map((i) => i.message)).toEqual([
      'Enter your first name',
      'Phone must be 50 characters or fewer',
    ]);
    // Original issues must remain completely unmutated
    expect(err.issues.map((i) => i.message)).toEqual(originalMessages);
    expect(localized.issues).not.toBe(err.issues);
    expect(localized.issues[0]).not.toBe(err.issues[0]);
  });

  test('returns translated generic Validation error when issues array is empty', () => {
    const emptyErr = new z.ZodError([]);
    expect(zodMessage(emptyErr)).toBe('Ошибка валидации');
    expect(runWithLocale('en', () => zodMessage(emptyErr))).toBe('Validation error');
  });
});
