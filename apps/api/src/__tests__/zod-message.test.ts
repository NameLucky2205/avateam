// Сообщение об ошибке проверки должно называть поле и говорить, что с ним не так.
import { describe, test, expect } from 'vitest';
import { z } from 'zod';
import { zodMessage } from '../zod-message.js';

const failure = (schema: z.ZodTypeAny, value: unknown): z.ZodError => {
  const res = schema.safeParse(value);
  if (res.success) throw new Error('ожидалась ошибка проверки');
  return res.error;
};

describe('zodMessage', () => {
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
