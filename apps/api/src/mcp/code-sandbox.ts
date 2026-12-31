/**
 * Изолированная WebAssembly-песочница QuickJS для MCP Code Mode и аналитических
 * сценариев встроенного ИИ-ассистента.
 *
 * Архитектура безопасности:
 * - Код исполняется в чистом WASM-модуле QuickJS без доступа к файловой системе,
 *   сети (`fetch`), переменным окружения (`process.env`), Node API и таймерам.
 * - На каждый запуск создаётся одноразовый runtime и контекст; после завершения
 *   оба гарантированно освобождаются (`dispose`).
 * - Единственный мост наружу — JSON-сериализуемые вызовы `erp.call(tool, args)`
 *   (и опционально `erp.runSkill` / `erp.listSkills` / `erp.saveSkill`), каждый
 *   из которых на хосте проходит RBAC, `keyAllowsTool`, `edition`, RLS и аудит.
 * - Жёсткие лимиты: память WASM, глубина стека, CPU/wall-clock таймаут, размер
 *   исходного кода, число вызовов инструментов, размер итогового результата и логов.
 */
import { randomBytes } from 'node:crypto';
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync';
import { getLocale, t } from '@avateam/shared';

export const SANDBOX_DEFAULTS = {
  memoryLimitBytes: 32 * 1024 * 1024,
  maxMemoryLimitBytes: 64 * 1024 * 1024,
  /** Меньше стека WASM/V8, чтобы QuickJS ловил рекурсию сам до переполнения хост-стека. */
  maxStackSizeBytes: 128 * 1024,
  timeoutMs: 10_000,
  maxTimeoutMs: 30_000,
  maxToolCalls: 25,
  maxAllowedToolCalls: 50,
  maxCodeBytes: 32 * 1024,
  maxResultBytes: 32 * 1024,
  maxLogBytes: 8 * 1024,
  maxLogEntries: 100,
} as const;

export interface SandboxToolCallRecord {
  tool: string;
  durationMs: number;
  ok: boolean;
  error?: string;
}

export interface SandboxSkillHost {
  listSkills?: () => Promise<unknown>;
  runSkill?: (slug: string, input: Record<string, unknown>) => Promise<unknown>;
  saveSkill?: (payload: Record<string, unknown>) => Promise<unknown>;
}

export interface RunCodeSandboxOptions {
  /** Тело async-функции на JavaScript (может использовать `await` и `return`). */
  code: string;
  /** Список имён инструментов, доступных текущему запуску (показывается в `erp.tools`). */
  allowedToolNames: readonly string[];
  /** Хост-обработчик `await erp.call(name, args)`. Должен сам проверять RBAC/RLS/policy. */
  callTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Опциональные хост-обработчики сохранённых навыков (`erp.runSkill` и др.). */
  skills?: SandboxSkillHost;
  /** Опциональные входные параметры (доступны в коде как `input`, read-only). */
  input?: Record<string, unknown>;
  /** Лимит памяти WASM (по умолчанию 32 МБ, не выше 64 МБ). */
  memoryLimitBytes?: number;
  /** Таймаут выполнения в мс (по умолчанию 10 000, не выше 30 000). */
  timeoutMs?: number;
  /** Максимум вызовов `erp.call(...)` за один запуск (по умолчанию 25, не выше 50). */
  maxToolCalls?: number;
  /** Максимум байт JSON-ответа (по умолчанию 32 КБ). */
  maxResultBytes?: number;
}

export interface RunCodeSandboxResult {
  result: unknown;
  logs: string[];
  toolCalls: SandboxToolCallRecord[];
  durationMs: number;
  stats: {
    callsCount: number;
    resultBytes: number;
    truncatedLogs: boolean;
  };
}

export class SandboxError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, code: string, status = 400) {
    super(message);
    this.name = 'SandboxError';
    this.code = code;
    this.status = status;
  }
}

export const MAX_CONCURRENT_SANDBOXES = 6;

let activeSandboxes = 0;
let maxConcurrentSandboxes = MAX_CONCURRENT_SANDBOXES;

/** Текущее число одновременно работающих QuickJS-WASM песочниц в процессе. */
export function activeSandboxCount(): number {
  return activeSandboxes;
}

/** Только для тестов: переопределить потолок одновременных песочниц. */
export function setMaxConcurrentSandboxesForTest(limit: number): void {
  maxConcurrentSandboxes = Math.max(1, Math.trunc(limit));
}

let wasmModulePromise: Promise<QuickJSWASMModule> | null = null;

/** Загрузить и закешировать WASM-модуль QuickJS один раз на процесс (с автосбросом при WASM abort). */
function getQuickJsModule(): Promise<QuickJSWASMModule> {
  if (!wasmModulePromise) {
    wasmModulePromise = newQuickJSWASMModuleFromVariant(RELEASE_SYNC).catch((err) => {
      wasmModulePromise = null;
      throw err;
    });
  }
  return wasmModulePromise;
}

function resetQuickJsModuleOnWasmAbort(err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (
    err instanceof WebAssembly.RuntimeError
    || msg.includes('Aborted(')
    || msg.includes('unreachable')
  ) {
    wasmModulePromise = null;
  }
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(value)));
}

function formatVmError(dumped: unknown): string {
  if (typeof dumped === 'string') return dumped;
  if (dumped && typeof dumped === 'object') {
    const obj = dumped as { name?: unknown; message?: unknown };
    const name = typeof obj.name === 'string' ? obj.name : 'Error';
    const message = typeof obj.message === 'string' ? obj.message : JSON.stringify(dumped);
    return `${name}: ${message}`;
  }
  return String(dumped);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeJsonSerialize(value: unknown): string {
  const serialized = JSON.stringify(value === undefined ? null : value);
  return serialized === undefined ? 'null' : serialized;
}

/**
 * Проверяет синтаксис тела async-функции строго в режиме compileOnly (без исполнения кода).
 * Случайная 128-битная метка `L: { <code>; break L; }` гарантирует, что несбалансированная
 * закрывающая `}` в пользовательском коде не может выйти за пределы функции (даже с учётом
 * особенности QuickJS `new AsyncFunction`, парсящего тело как скрипт). Вторая проверка без
 * завершающего `break` отсекает оборванные конструкции вроде `else` или `label:` в конце.
 */
function compileCheckAsyncBody(vm: QuickJSContext, code: string): { ok: true } | { ok: false; error: string } {
  const label = `__sb_${randomBytes(16).toString('hex')}`;
  if (code.includes(label)) {
    return { ok: false, error: 'SyntaxError: invalid sandbox label' };
  }
  const checks = [
    `(async function () {\n${label}: {\n${code}\n;break ${label};\n}\n})`,
    `(async function () {\n${code}\n})`,
  ];
  for (const wrapped of checks) {
    const res = vm.evalCode(wrapped, 'syntax-check.js', { compileOnly: true });
    if (res.error) {
      let dumped: unknown;
      try {
        dumped = vm.dump(res.error);
      } finally {
        res.error.dispose();
      }
      return { ok: false, error: formatVmError(dumped) };
    }
    res.value.dispose();
  }
  return { ok: true };
}

/**
 * Проверить синтаксис JS-кода внутри QuickJS без его исполнения.
 * Используется при сохранении навыков, чтобы отсечь сломанный код до записи в БД.
 */
export async function validateSandboxSyntax(code: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const locale = getLocale();
  if (typeof code !== 'string' || !code.trim()) {
    return { ok: false, error: t('Код скрипта не может быть пустым', undefined, locale) };
  }
  if (Buffer.byteLength(code, 'utf8') > SANDBOX_DEFAULTS.maxCodeBytes) {
    return {
      ok: false,
      error: t('Размер кода превышает предел {v0} байт', { v0: SANDBOX_DEFAULTS.maxCodeBytes }, locale),
    };
  }
  const mod = await getQuickJsModule();
  const rt = mod.newRuntime();
  rt.setMemoryLimit(8 * 1024 * 1024);
  rt.setMaxStackSize(256 * 1024);
  const deadline = Date.now() + 1000;
  rt.setInterruptHandler(() => Date.now() > deadline);
  const vm = rt.newContext();
  try {
    return compileCheckAsyncBody(vm, code);
  } finally {
    vm.dispose();
    rt.dispose();
  }
}

/**
 * Запустить JavaScript-код в одноразовой изолированной QuickJS-WASM песочнице.
 */
export async function runCodeInSandbox(opts: RunCodeSandboxOptions): Promise<RunCodeSandboxResult> {
  const startedAt = Date.now();
  const locale = getLocale();
  const tr = (source: string, params?: Record<string, string | number>): string => t(source, params, locale);
  if (typeof opts.code !== 'string' || !opts.code.trim()) {
    throw new SandboxError(tr('Передайте непустой JavaScript-код для выполнения'), 'sandbox_empty_code', 400);
  }
  const codeBytes = Buffer.byteLength(opts.code, 'utf8');
  if (codeBytes > SANDBOX_DEFAULTS.maxCodeBytes) {
    throw new SandboxError(
      tr('Размер кода ({v0} байт) превышает предел {v1} байт', { v0: codeBytes, v1: SANDBOX_DEFAULTS.maxCodeBytes }),
      'sandbox_code_too_large',
      400,
    );
  }

  const memoryLimitBytes = clampInt(
    opts.memoryLimitBytes,
    SANDBOX_DEFAULTS.memoryLimitBytes,
    4 * 1024 * 1024,
    SANDBOX_DEFAULTS.maxMemoryLimitBytes,
  );
  const timeoutMs = clampInt(opts.timeoutMs, SANDBOX_DEFAULTS.timeoutMs, 100, SANDBOX_DEFAULTS.maxTimeoutMs);
  const maxToolCalls = clampInt(
    opts.maxToolCalls,
    SANDBOX_DEFAULTS.maxToolCalls,
    1,
    SANDBOX_DEFAULTS.maxAllowedToolCalls,
  );
  const maxResultBytes = clampInt(
    opts.maxResultBytes,
    SANDBOX_DEFAULTS.maxResultBytes,
    512,
    SANDBOX_DEFAULTS.maxResultBytes * 4,
  );

  if (activeSandboxes >= maxConcurrentSandboxes) {
    throw new SandboxError(
      tr('Слишком много одновременных запусков песочницы (лимит {v0}). Попробуйте позже.', { v0: maxConcurrentSandboxes }),
      'sandbox_concurrency_limit',
      429,
    );
  }
  activeSandboxes += 1;

  try {
    return await executeCodeInSandbox(opts, {
      startedAt,
      tr,
      memoryLimitBytes,
      timeoutMs,
      maxToolCalls,
      maxResultBytes,
    });
  } finally {
    activeSandboxes -= 1;
  }
}

async function executeCodeInSandbox(
  opts: RunCodeSandboxOptions,
  cfg: {
    startedAt: number;
    tr: (source: string, params?: Record<string, string | number>) => string;
    memoryLimitBytes: number;
    timeoutMs: number;
    maxToolCalls: number;
    maxResultBytes: number;
  },
): Promise<RunCodeSandboxResult> {
  const { startedAt, tr, memoryLimitBytes, timeoutMs, maxToolCalls, maxResultBytes } = cfg;
  const mod = await getQuickJsModule();
  const rt = mod.newRuntime();
  rt.setMemoryLimit(memoryLimitBytes);
  rt.setMaxStackSize(SANDBOX_DEFAULTS.maxStackSizeBytes);

  let timedOut = false;
  const deadline = Date.now() + timeoutMs;
  rt.setInterruptHandler(() => {
    if (Date.now() > deadline) {
      timedOut = true;
      return true;
    }
    return false;
  });

  const vm = rt.newContext();
  let disposed = false;
  let callsCount = 0;
  let logBytes = 0;
  let truncatedLogs = false;
  const logs: string[] = [];
  const toolCalls: SandboxToolCallRecord[] = [];
  const inFlight = new Set<Promise<void>>();
  let hostTimer: ReturnType<typeof setTimeout> | undefined;

  const pushLog = (level: 'log' | 'warn' | 'error', text: string): void => {
    if (logs.length >= SANDBOX_DEFAULTS.maxLogEntries) {
      truncatedLogs = true;
      return;
    }
    const line = level === 'log' ? text : `[${level}] ${text}`;
    const bytes = Buffer.byteLength(line, 'utf8');
    if (logBytes + bytes > SANDBOX_DEFAULTS.maxLogBytes) {
      truncatedLogs = true;
      return;
    }
    logBytes += bytes;
    logs.push(line);
  };

  let resolveRun!: (rawJson: string) => void;
  let rejectRun!: (err: Error) => void;
  const runOutcome = new Promise<string>((res, rej) => {
    resolveRun = res;
    rejectRun = rej;
  });

  const mapSandboxMessageError = (msg: string): SandboxError => {
    if (timedOut || msg.includes('interrupted')) {
      return new SandboxError(
        timedOut
          ? tr('Превышено время выполнения скрипта ({v0} мс)', { v0: timeoutMs })
          : tr('Выполнение скрипта прервано лимитом ресурсов (память или время)'),
        timedOut ? 'sandbox_timeout' : 'sandbox_resource_limit',
        408,
      );
    }
    if (msg.includes('out of memory') || msg.includes('stack overflow') || msg.includes('Maximum call stack') || msg.includes('Aborted(')) {
      return new SandboxError(tr('Превышен лимит памяти/стека песочницы: {v0}', { v0: msg }), 'sandbox_resource_limit', 400);
    }
    return new SandboxError(msg, 'sandbox_runtime_error', 400);
  };

  const mapPendingJobError = (errHandle: QuickJSHandle): SandboxError => {
    let dumped: unknown;
    try {
      // Снимаем лимит памяти перед дампом ошибки, чтобы при OOM vm.dump не упал вторично.
      rt.setMemoryLimit(-1);
      dumped = vm.dump(errHandle);
    } finally {
      errHandle.dispose();
    }
    return mapSandboxMessageError(formatVmError(dumped));
  };

  /** Оборачивает асинхронный хост-вызов в QuickJS Promise с защитой от dispose и JSON-барьером. */
  const registerAsyncBridge = (
    name: string,
    handler: (args: QuickJSHandle[]) => Promise<unknown>,
  ): void => {
    const fn = vm.newFunction(name, (...rawHandles: QuickJSHandle[]) => {
      const deferred = vm.newPromise();
      const job = (async () => {
        try {
          const data = await handler(rawHandles);
          if (disposed || !vm.alive) return;
          const jsonStr = safeJsonSerialize(data);
          const strHandle = vm.newString(jsonStr);
          deferred.resolve(strHandle);
          strHandle.dispose();
        } catch (err) {
          if (disposed || !vm.alive) return;
          const message = err instanceof Error ? err.message : String(err);
          const errHandle = vm.newError(message);
          deferred.reject(errHandle);
          errHandle.dispose();
        } finally {
          if (!disposed && rt.alive && vm.alive) {
            try {
              const pendingResult = rt.executePendingJobs();
              if (pendingResult.error) {
                rejectRun(mapPendingJobError(pendingResult.error));
              }
            } catch (pendingErr) {
              resetQuickJsModuleOnWasmAbort(pendingErr);
              const msg = pendingErr instanceof Error ? pendingErr.message : String(pendingErr);
              rejectRun(mapSandboxMessageError(msg));
            }
          }
        }
      })();
      inFlight.add(job);
      void job.finally(() => inFlight.delete(job));
      return deferred.handle;
    });
    vm.setProp(vm.global, name, fn);
    fn.dispose();
  };

  try {
    // Одноразовые sync-колбэки завершения вместо vm.resolvePromise: не оставляют
    // висячих GC-ссылок внутри QuickJS при таймауте/OOM.
    const doneOk = vm.newFunction('__sandboxResolve', (jsonH) => {
      const text = vm.typeof(jsonH) === 'string' ? vm.getString(jsonH) : 'null';
      resolveRun(text);
    });
    vm.setProp(vm.global, '__sandboxResolve', doneOk);
    doneOk.dispose();

    const doneErr = vm.newFunction('__sandboxReject', (msgH, codeH) => {
      const msg = vm.typeof(msgH) === 'string' ? vm.getString(msgH) : tr('Ошибка выполнения скрипта');
      const code = codeH && vm.typeof(codeH) === 'string' ? vm.getString(codeH) : '';
      if (timedOut || msg.includes('interrupted')) {
        rejectRun(new SandboxError(
          timedOut
            ? tr('Превышено время выполнения скрипта ({v0} мс)', { v0: timeoutMs })
            : tr('Выполнение скрипта прервано лимитом ресурсов (память или время)'),
          timedOut ? 'sandbox_timeout' : 'sandbox_resource_limit',
          408,
        ));
        return;
      }
      if (msg.includes('out of memory') || msg.includes('stack overflow') || msg.includes('Maximum call stack')) {
        rejectRun(new SandboxError(tr('Превышен лимит памяти/стека песочницы: {v0}', { v0: msg }), 'sandbox_resource_limit', 400));
        return;
      }
      if (code === 'sandbox_serialization_error') {
        rejectRun(new SandboxError(
          tr('Результат скрипта не сериализуется в JSON: {v0}', { v0: msg }),
          'sandbox_serialization_error',
          400,
        ));
        return;
      }
      rejectRun(new Error(msg));
    });
    vm.setProp(vm.global, '__sandboxReject', doneErr);
    doneErr.dispose();

    // Мост логирования console.{log,warn,error} — только в буфер, без stdout.
    const logBridge = vm.newFunction('__sandboxLog', (levelH, msgH) => {
      const levelRaw = vm.getString(levelH);
      const level = levelRaw === 'warn' || levelRaw === 'error' ? levelRaw : 'log';
      pushLog(level, vm.getString(msgH));
    });
    vm.setProp(vm.global, '__sandboxLog', logBridge);
    logBridge.dispose();

    // Основной мост: erp.call(toolName, args)
    registerAsyncBridge('__hostCallTool', async (handles) => {
      const toolName = handles[0] ? vm.getString(handles[0]) : '';
      const rawArgsJson = handles[1] ? vm.getString(handles[1]) : '{}';
      if (!toolName.trim()) {
        throw new SandboxError(tr('Укажите имя инструмента в erp.call(name, args)'), 'sandbox_invalid_tool', 400);
      }
      if (callsCount >= maxToolCalls) {
        throw new SandboxError(
          tr('Превышен лимит вызовов инструментов за один запуск ({v0})', { v0: maxToolCalls }),
          'sandbox_call_limit',
          429,
        );
      }
      let parsedArgs: Record<string, unknown> = {};
      if (rawArgsJson.trim()) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawArgsJson);
        } catch {
          throw new SandboxError(tr('Аргументы erp.call должны быть сериализуемым JSON-объектом'), 'sandbox_invalid_args', 400);
        }
        if (parsed !== null && parsed !== undefined && !isRecord(parsed)) {
          throw new SandboxError(tr('Аргументы erp.call должны быть объектом'), 'sandbox_invalid_args', 400);
        }
        parsedArgs = parsed ?? {};
      }

      callsCount += 1;
      const callStart = Date.now();
      try {
        const out = await opts.callTool(toolName, parsedArgs);
        toolCalls.push({ tool: toolName, durationMs: Date.now() - callStart, ok: true });
        return out;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        toolCalls.push({ tool: toolName, durationMs: Date.now() - callStart, ok: false, error: message });
        throw err;
      }
    });

    // Мосты навыков (если подключены)
    if (opts.skills?.listSkills) {
      const listFn = opts.skills.listSkills;
      registerAsyncBridge('__hostListSkills', async () => listFn());
    }
    if (opts.skills?.runSkill) {
      const runSkillFn = opts.skills.runSkill;
      registerAsyncBridge('__hostRunSkill', async (handles) => {
        const slug = handles[0] ? vm.getString(handles[0]) : '';
        const rawInput = handles[1] ? vm.getString(handles[1]) : '{}';
        let parsedInput: Record<string, unknown> = {};
        if (rawInput.trim()) {
          const parsed = JSON.parse(rawInput);
          if (parsed !== null && parsed !== undefined && !isRecord(parsed)) {
            throw new SandboxError(tr('Параметры навыка input должны быть объектом'), 'sandbox_invalid_args', 400);
          }
          parsedInput = parsed ?? {};
        }
        if (callsCount >= maxToolCalls) {
          throw new SandboxError(
            tr('Превышен лимит вызовов за один запуск ({v0})', { v0: maxToolCalls }),
            'sandbox_call_limit',
            429,
          );
        }
        callsCount += 1;
        const callStart = Date.now();
        try {
          const out = await runSkillFn(slug, parsedInput);
          toolCalls.push({ tool: `skill:${slug}`, durationMs: Date.now() - callStart, ok: true });
          return out;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          toolCalls.push({ tool: `skill:${slug}`, durationMs: Date.now() - callStart, ok: false, error: message });
          throw err;
        }
      });
    }
    if (opts.skills?.saveSkill) {
      const saveSkillFn = opts.skills.saveSkill;
      registerAsyncBridge('__hostSaveSkill', async (handles) => {
        const rawPayload = handles[0] ? vm.getString(handles[0]) : '{}';
        const parsed = JSON.parse(rawPayload);
        if (!isRecord(parsed)) {
          throw new SandboxError(tr('Аргумент erp.saveSkill должен быть объектом'), 'sandbox_invalid_args', 400);
        }
        if (callsCount >= maxToolCalls) {
          throw new SandboxError(
            tr('Превышен лимит вызовов за один запуск ({v0})', { v0: maxToolCalls }),
            'sandbox_call_limit',
            429,
          );
        }
        callsCount += 1;
        const callStart = Date.now();
        try {
          const out = await saveSkillFn(parsed);
          toolCalls.push({ tool: 'skill:save', durationMs: Date.now() - callStart, ok: true });
          return out;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          toolCalls.push({ tool: 'skill:save', durationMs: Date.now() - callStart, ok: false, error: message });
          throw err;
        }
      });
    }

    // Бутстрап внутри песочницы: строгий read-only `erp`, `input` и `console`,
    // затем скрываем сырые __host* и __sandboxLog мосты с globalThis.
    const bootstrapPayload = JSON.stringify({
      tools: [...opts.allowedToolNames],
      input: opts.input ?? {},
      hasListSkills: Boolean(opts.skills?.listSkills),
      hasRunSkill: Boolean(opts.skills?.runSkill),
      hasSaveSkill: Boolean(opts.skills?.saveSkill),
    });

    const bootstrapCode = `
      (() => {
        const cfg = ${bootstrapPayload};
        const rawCall = globalThis.__hostCallTool;
        const rawLog = globalThis.__sandboxLog;
        const rawListSkills = globalThis.__hostListSkills;
        const rawRunSkill = globalThis.__hostRunSkill;
        const rawSaveSkill = globalThis.__hostSaveSkill;
        const rawResolve = globalThis.__sandboxResolve;
        const rawReject = globalThis.__sandboxReject;
        delete globalThis.__hostCallTool;
        delete globalThis.__sandboxLog;
        delete globalThis.__hostListSkills;
        delete globalThis.__hostRunSkill;
        delete globalThis.__hostSaveSkill;
        delete globalThis.__sandboxResolve;
        delete globalThis.__sandboxReject;

        const jsonStringify = JSON.stringify;
        const jsonParse = JSON.parse;
        const toStr = String;
        const promiseResolve = Promise.resolve.bind(Promise);
        const promiseThen = Promise.prototype.then;
        const fnCall = Function.prototype.call;
        const callThen = fnCall.bind(promiseThen);
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const toStringSafe = (v) => {
          try { return toStr(v); } catch { return '[unprintable]'; }
        };
        const formatError = (err) => {
          try {
            if (err && typeof err === 'object' && err.message) {
              return (err.name || 'Error') + ': ' + err.message;
            }
            return toStringSafe(err);
          } catch {
            return 'Error';
          }
        };

        const fmt = (args) => args.map((a) => {
          if (typeof a === 'string') return a;
          try { return jsonStringify(a); } catch { return toStringSafe(a); }
        }).join(' ');

        const safeConsole = Object.freeze({
          log: (...a) => rawLog('log', fmt(a)),
          warn: (...a) => rawLog('warn', fmt(a)),
          error: (...a) => rawLog('error', fmt(a)),
        });

        const erpApi = {
          tools: Object.freeze([...cfg.tools]),
          async call(toolName, args) {
            const raw = await rawCall(toStr(toolName), jsonStringify(args === undefined ? {} : args));
            return jsonParse(raw);
          },
        };
        if (cfg.hasListSkills) {
          erpApi.listSkills = async () => jsonParse(await rawListSkills());
        }
        if (cfg.hasRunSkill) {
          erpApi.runSkill = async (slug, skillInput) =>
            jsonParse(await rawRunSkill(toStr(slug), jsonStringify(skillInput === undefined ? {} : skillInput)));
        }
        if (cfg.hasSaveSkill) {
          erpApi.saveSkill = async (payload) =>
            jsonParse(await rawSaveSkill(jsonStringify(payload === undefined ? {} : payload)));
        }

        const deepFreeze = (obj) => {
          if (obj && typeof obj === 'object') {
            Object.freeze(obj);
            for (const v of Object.values(obj)) deepFreeze(v);
          }
          return obj;
        };

        globalThis.console = safeConsole;
        globalThis.erp = Object.freeze(erpApi);
        globalThis.input = deepFreeze(cfg.input);
        return (code) => {
          const userFn = new AsyncFunction(code);
          let resultPromise;
          try {
            resultPromise = userFn();
          } catch (err) {
            rawReject(formatError(err));
            return;
          }
          const target = resultPromise && typeof resultPromise === 'object'
            ? resultPromise
            : promiseResolve(resultPromise);
          callThen(
            target,
            (val) => {
              let serialized;
              try {
                serialized = jsonStringify(val === undefined ? null : val);
              } catch (serErr) {
                rawReject(formatError(serErr), 'sandbox_serialization_error');
                return;
              }
              if (typeof serialized !== 'string') {
                rawReject(typeof val + ' cannot be serialized to JSON', 'sandbox_serialization_error');
                return;
              }
              rawResolve(serialized);
            },
            (err) => rawReject(formatError(err)),
          );
        };
      })();
    `;

    const bootRes = vm.evalCode(bootstrapCode, 'bootstrap.js');
    if (bootRes.error) {
      const msg = formatVmError(vm.dump(bootRes.error));
      bootRes.error.dispose();
      throw new SandboxError(tr('Ошибка инициализации песочницы: {v0}', { v0: msg }), 'sandbox_init_error', 500);
    }
    const runUserHandle = bootRes.value;

    // До компиляции через AsyncFunction проверяем тело в режиме compileOnly с одноразовой меткой,
    // чтобы исключить побег из обёртки через несбалансированную `}` в QuickJS.
    const syntaxCheck = compileCheckAsyncBody(vm, opts.code);
    if (!syntaxCheck.ok) {
      runUserHandle.dispose();
      if (timedOut) {
        throw new SandboxError(tr('Превышено время выполнения скрипта ({v0} мс)', { v0: timeoutMs }), 'sandbox_timeout', 408);
      }
      throw new SandboxError(tr('Ошибка синтаксиса/запуска: {v0}', { v0: syntaxCheck.error }), 'sandbox_eval_error', 400);
    }

    // Передаём код строковым хэндлом в замыкание бутстрапа (без интерполяции и без глобального __finishSandbox).
    const codeHandle = vm.newString(opts.code);
    let evalRes: ReturnType<typeof vm.callFunction>;
    try {
      evalRes = vm.callFunction(runUserHandle, vm.undefined, codeHandle);
    } finally {
      codeHandle.dispose();
      runUserHandle.dispose();
    }
    if (evalRes.error) {
      let dumped: unknown;
      try {
        dumped = vm.dump(evalRes.error);
      } finally {
        evalRes.error.dispose();
      }
      const msg = formatVmError(dumped);
      if (timedOut || msg.includes('interrupted')) {
        throw new SandboxError(
          timedOut
            ? tr('Превышено время выполнения скрипта ({v0} мс)', { v0: timeoutMs })
            : tr('Выполнение скрипта прервано лимитом ресурсов (память или время)'),
          timedOut ? 'sandbox_timeout' : 'sandbox_resource_limit',
          408,
        );
      }
      if (msg.includes('out of memory') || msg.includes('stack overflow') || msg.includes('Maximum call stack')) {
        throw new SandboxError(tr('Превышен лимит памяти/стека песочницы: {v0}', { v0: msg }), 'sandbox_resource_limit', 400);
      }
      throw new SandboxError(tr('Ошибка синтаксиса/запуска: {v0}', { v0: msg }), 'sandbox_eval_error', 400);
    }
    evalRes.value.dispose();

    const initialJobs = rt.executePendingJobs();
    if (initialJobs.error) {
      throw mapPendingJobError(initialJobs.error);
    }

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      hostTimer = setTimeout(() => {
        timedOut = true;
        reject(new SandboxError(tr('Превышено время выполнения скрипта ({v0} мс)', { v0: timeoutMs }), 'sandbox_timeout', 408));
      }, timeoutMs + 50);
    });

    let rawJson: string;
    try {
      rawJson = await Promise.race([runOutcome, timeoutPromise]);
    } catch (err) {
      if (err instanceof SandboxError) throw err;
      resetQuickJsModuleOnWasmAbort(err);
      const msg = err instanceof Error ? err.message : String(err);
      if (timedOut || msg.includes('interrupted')) {
        throw new SandboxError(
          timedOut
            ? tr('Превышено время выполнения скрипта ({v0} мс)', { v0: timeoutMs })
            : tr('Выполнение скрипта прервано лимитом ресурсов (память или время)'),
          timedOut ? 'sandbox_timeout' : 'sandbox_resource_limit',
          408,
        );
      }
      if (msg.includes('out of memory') || msg.includes('stack overflow') || msg.includes('Maximum call stack')) {
        throw new SandboxError(tr('Превышен лимит памяти/стека песочницы: {v0}', { v0: msg }), 'sandbox_resource_limit', 400);
      }
      throw new SandboxError(msg, 'sandbox_runtime_error', 400);
    }

    const resultBytes = Buffer.byteLength(rawJson, 'utf8');
    if (resultBytes > maxResultBytes) {
      throw new SandboxError(
        tr('Размер результата ({v0} байт) превышает лимит {v1} байт. Отфильтруйте или агрегируйте данные внутри скрипта перед return.', { v0: resultBytes, v1: maxResultBytes }),
        'sandbox_result_too_large',
        413,
      );
    }

    const parsedResult: unknown = rawJson ? JSON.parse(rawJson) : null;
    return {
      result: parsedResult,
      logs,
      toolCalls,
      durationMs: Date.now() - startedAt,
      stats: {
        callsCount,
        resultBytes,
        truncatedLogs,
      },
    };
  } catch (outerErr) {
    if (outerErr instanceof SandboxError) throw outerErr;
    resetQuickJsModuleOnWasmAbort(outerErr);
    const msg = outerErr instanceof Error ? outerErr.message : String(outerErr);
    if (msg.includes('stack') || msg.includes('memory') || msg.includes('Aborted(')) {
      throw new SandboxError(tr('Превышен лимит ресурсов песочницы: {v0}', { v0: msg }), 'sandbox_resource_limit', 400);
    }
    throw new SandboxError(msg, 'sandbox_runtime_error', 400);
  } finally {
    disposed = true;
    if (hostTimer) clearTimeout(hostTimer);
    try {
      rt.removeInterruptHandler();
      // Снимаем лимит памяти перед очисткой, чтобы после OOM QuickJS спокойно собрал GC-объекты.
      rt.setMemoryLimit(-1);
      if (vm.alive) vm.dispose();
      if (rt.alive) rt.dispose();
    } catch (disposeErr) {
      resetQuickJsModuleOnWasmAbort(disposeErr);
    }
    if (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }
}
