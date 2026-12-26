import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { InvalidToolArgs } from './args.js';
import {
  mapRpcError,
  RPC_INTERNAL,
  RPC_INVALID_PARAMS,
  RPC_METHOD_NOT_FOUND,
  RPC_UNAUTHORIZED,
} from './errors.js';

describe('mapRpcError', () => {
  it('сохраняет структурированные поля InvalidToolArgs и добавляет hint по имени инструмента', () => {
    const err = new InvalidToolArgs('Поле "boardId" обязательно', {
      code: 'missing_field',
      missing: ['boardId'],
      allowed: ['planned', 'active'],
    });
    expect(mapRpcError(err, { toolName: 'list_sprints' })).toEqual({
      code: RPC_INVALID_PARAMS,
      message: 'Поле "boardId" обязательно',
      data: {
        code: 'missing_field',
        missing: ['boardId'],
        allowed: ['planned', 'active'],
        hint: 'Проверьте аргументы по схеме инструмента "list_sprints" (tools/list).',
      },
    });
  });

  it('разворачивает ZodError в список полей и подсказку', () => {
    const schema = z.object({ title: z.string(), dueAt: z.string() });
    const parsed = schema.safeParse({ title: 123 });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const mapped = mapRpcError(parsed.error, { toolName: 'create_record' });
      expect(mapped.code).toBe(RPC_INVALID_PARAMS);
      expect(mapped.message).toContain('title');
      expect(mapped.data).toMatchObject({
        code: 'validation_error',
        missing: ['title', 'dueAt'],
      });
      expect(mapped.data?.hint).toContain('create_record');
    }
  });

  it('мапит 403 tool_not_allowed в RPC_UNAUTHORIZED с подсказкой с именем инструмента', () => {
    const mapped = mapRpcError(
      Object.assign(new Error('Инструмент не разрешён'), { status: 403, code: 'tool_not_allowed' }),
      { toolName: 'close_sprint' },
    );
    expect(mapped).toEqual({
      code: RPC_UNAUTHORIZED,
      message: 'Инструмент не разрешён',
      data: {
        code: 'tool_not_allowed',
        hint: 'Проверьте инструмент "close_sprint" в «Мои ИИ-агенты и MCP» и разрешения организации.',
      },
    });
  });

  it('добавляет доменные подсказки для 400/409/404/422 и rpcCode', () => {
    expect(mapRpcError(Object.assign(new Error('Не заполнены поля'), { status: 400, code: 'sprint_incomplete' }))).toMatchObject({
      code: RPC_INVALID_PARAMS,
      data: { code: 'sprint_incomplete', hint: expect.stringContaining('update_sprint') },
    });

    expect(mapRpcError(Object.assign(new Error('Конфликт'), { status: 409, code: 'idempotency_conflict' }))).toMatchObject({
      code: RPC_INVALID_PARAMS,
      data: { code: 'idempotency_conflict', hint: expect.stringContaining('idempotencyKey') },
    });

    expect(mapRpcError(Object.assign(new Error('Есть подзадачи'), { status: 409, code: 'open_children' }))).toMatchObject({
      code: RPC_INVALID_PARAMS,
      data: { code: 'open_children', hint: expect.stringContaining('closeChildren=true') },
    });

    expect(mapRpcError(Object.assign(new Error('Не найдено'), { status: 404 }))).toMatchObject({
      code: RPC_INVALID_PARAMS,
      data: { code: 'not_found', hint: expect.stringContaining('list_*') },
    });

    expect(mapRpcError(Object.assign(new Error('Неподдерживаемое значение'), { status: 422 }))).toMatchObject({
      code: RPC_INVALID_PARAMS,
      message: 'Неподдерживаемое значение',
      data: { code: 'invalid_args' },
    });

    expect(mapRpcError(Object.assign(new Error('Метод не найден'), { rpcCode: RPC_METHOD_NOT_FOUND }))).toMatchObject({
      code: RPC_METHOD_NOT_FOUND,
      data: { code: 'method_not_found', hint: expect.stringContaining('tools/list') },
    });
  });

  it('скрывает сырой текст внутренних и PostgreSQL-ошибок при RPC_INTERNAL', () => {
    const pgErr = Object.assign(
      new Error('insert or update on table "records" violates foreign key constraint "records_project_id_fkey"'),
      { code: '23503' },
    );
    expect(mapRpcError(pgErr)).toEqual({
      code: RPC_INTERNAL,
      message: 'Внутренняя ошибка',
      data: { code: 'internal', hint: 'Повторите запрос позже или проверьте журнал сервера.' },
    });
  });
});
