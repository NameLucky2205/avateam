// Информативные ошибки MCP (GitLab #457): к коду и тексту добавляет
// структурированное поле data (code, missing, hint, allowed), чтобы агент сразу
// понимал, чего не хватает и какой следующий шаг выполнить.
import { z } from 'zod';
import { InvalidToolArgs, type ToolErrorDetails } from './args.js';

export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_UNAUTHORIZED = -32000;
export const RPC_INTERNAL = -32603;

export interface RpcErrorData extends ToolErrorDetails {
  code: string;
}

export interface MappedRpcError {
  code: number;
  message: string;
  data?: RpcErrorData;
}

const DOMAIN_CODE_RE = /^[a-z][a-z0-9_]*$/i;

const KNOWN_CODE_HINTS: Readonly<Record<string, string>> = {
  sprint_incomplete: 'Заполните недостающие поля (даты startsOn/endsOn, цель goal, ёмкость capacity) через update_sprint и повторите start_sprint.',
  active_sprint_exists: 'На доске уже идёт активный спринт — завершите его через close_sprint, затем запустите новый.',
  sprint_already_active: 'Спринт уже активен — проверьте состояние через list_sprints.',
  idempotency_conflict: 'Этот idempotencyKey уже использовался с другими аргументами. Передайте новый idempotencyKey для нового запроса.',
  idempotency_in_progress: 'Запрос с этим idempotencyKey ещё выполняется. Повторите через несколько секунд с тем же ключом.',
  tool_not_allowed: 'Проверьте инструменты ключа в «Мои ИИ-агенты и MCP» и разрешения организации.',
  open_children: 'У записи есть открытые подзадачи. Проверьте их и повторите с closeChildren=true, если нужно закрыть вместе.',
};

function cleanData(data: Partial<RpcErrorData> & { code: string }): RpcErrorData {
  return {
    code: data.code,
    ...(data.missing && data.missing.length > 0 ? { missing: data.missing } : {}),
    ...(data.allowed && data.allowed.length > 0 ? { allowed: data.allowed } : {}),
    ...(data.hint ? { hint: data.hint } : {}),
  };
}

/** Извлечь код JSON-RPC, сообщение и подсказку (data) из ошибки обработчика. */
export function mapRpcError(e: unknown, context?: { toolName?: string }): MappedRpcError {
  if (e instanceof InvalidToolArgs) {
    const d = e.details;
    const data = cleanData({
      code: d?.code ?? 'invalid_args',
      missing: d?.missing,
      allowed: d?.allowed,
      hint: d?.hint ?? (context?.toolName ? `Проверьте аргументы по схеме инструмента "${context.toolName}" (tools/list).` : undefined),
    });
    return { code: RPC_INVALID_PARAMS, message: e.message, data };
  }

  if (e instanceof z.ZodError) {
    const missing = [...new Set(
      e.issues
        .filter((i) => i.code === 'invalid_type' && i.path.length > 0)
        .map((i) => i.path.join('.')),
    )];
    const summary = e.issues.slice(0, 3).map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');
    return {
      code: RPC_INVALID_PARAMS,
      message: summary ? `Ошибка валидации аргументов: ${summary}` : 'Ошибка валидации аргументов',
      data: cleanData({
        code: 'validation_error',
        missing,
        hint: context?.toolName
          ? `Исправьте указанные поля согласно inputSchema инструмента "${context.toolName}" и повторите вызов.`
          : 'Исправьте указанные поля и повторите вызов.',
      }),
    };
  }

  if (e && typeof e === 'object') {
    const obj = e as {
      rpcCode?: unknown;
      status?: unknown;
      code?: unknown;
      message?: unknown;
      hint?: unknown;
      missing?: unknown;
      allowed?: unknown;
    };
    const rawMessage = typeof obj.message === 'string' && obj.message ? obj.message : 'Внутренняя ошибка';
    const domainCode = typeof obj.code === 'string' && DOMAIN_CODE_RE.test(obj.code) ? obj.code : undefined;
    const explicitHint = typeof obj.hint === 'string' ? obj.hint : undefined;
    const missing = Array.isArray(obj.missing) ? obj.missing.filter((x): x is string => typeof x === 'string') : undefined;
    const allowed = Array.isArray(obj.allowed) ? obj.allowed.filter((x): x is string => typeof x === 'string') : undefined;

    if (typeof obj.rpcCode === 'number') {
      const data = cleanData({
        code: domainCode ?? (obj.rpcCode === RPC_METHOD_NOT_FOUND ? 'method_not_found' : 'invalid_params'),
        missing,
        allowed,
        hint: explicitHint ?? (domainCode ? KNOWN_CODE_HINTS[domainCode] : undefined)
          ?? (obj.rpcCode === RPC_METHOD_NOT_FOUND ? 'Запросите актуальный список инструментов через tools/list.' : undefined),
      });
      return { code: obj.rpcCode, message: rawMessage, data };
    }

    if (obj.status === 403 || obj.status === 401) {
      const codeKey = domainCode ?? 'forbidden';
      const toolHint = codeKey === 'tool_not_allowed' && context?.toolName
        ? `Проверьте инструмент "${context.toolName}" в «Мои ИИ-агенты и MCP» и разрешения организации.`
        : undefined;
      return {
        code: RPC_UNAUTHORIZED,
        message: rawMessage,
        data: cleanData({
          code: codeKey,
          hint: explicitHint ?? toolHint ?? KNOWN_CODE_HINTS[codeKey]
            ?? 'Проверьте права пользователя на этот проект/запись и роль ключа (member/admin).',
        }),
      };
    }

    if (obj.status === 404) {
      return {
        code: RPC_INVALID_PARAMS,
        message: rawMessage,
        data: cleanData({
          code: domainCode ?? 'not_found',
          hint: explicitHint ?? 'Проверьте переданный id и доступ к объекту через соответствующий инструмент чтения (list_*, get_*).',
        }),
      };
    }

    if (obj.status === 409) {
      const codeKey = domainCode ?? 'conflict';
      return {
        code: RPC_INVALID_PARAMS,
        message: rawMessage,
        data: cleanData({
          code: codeKey,
          missing,
          hint: explicitHint ?? KNOWN_CODE_HINTS[codeKey] ?? 'Состояние объекта изменилось — перечитайте данные и повторите действие.',
        }),
      };
    }

    if (typeof obj.status === 'number' && obj.status >= 400 && obj.status < 500) {
      const codeKey = domainCode ?? 'invalid_args';
      return {
        code: RPC_INVALID_PARAMS,
        message: rawMessage,
        data: cleanData({
          code: codeKey,
          missing,
          allowed,
          hint: explicitHint ?? (domainCode ? KNOWN_CODE_HINTS[domainCode] : undefined),
        }),
      };
    }
  }

  // Необработанные/внутренние ошибки БД и среды: сырой текст наружу не отдаём
  // (docs/agent/security.md); подробности уже пишутся в серверный журнал в routes.ts.
  return {
    code: RPC_INTERNAL,
    message: 'Внутренняя ошибка',
    data: { code: 'internal', hint: 'Повторите запрос позже или проверьте журнал сервера.' },
  };
}
