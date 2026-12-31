import { describe, expect, it, vi } from 'vitest';
import {
  activeSandboxCount,
  MAX_CONCURRENT_SANDBOXES,
  runCodeInSandbox,
  SandboxError,
  setMaxConcurrentSandboxesForTest,
  validateSandboxSyntax,
} from './code-sandbox.js';

describe('QuickJS-WASM песочница (code-sandbox)', () => {
  it('выполняет цепочку async erp.call, поддерживает Promise.all, фильтрацию на месте и console.log', async () => {
    const callTool = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'list_records') {
        return {
          items: Array.from({ length: 100 }, (_, i) => ({
            id: i + 1,
            title: `Задача ${i + 1}`,
            overdue: i < 3,
            amount: (i + 1) * 100,
          })),
        };
      }
      if (name === 'get_record') {
        return { id: args.id, title: `Детали #${args.id}` };
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    const out = await runCodeInSandbox({
      allowedToolNames: ['list_records', 'get_record'],
      callTool,
      code: `
        const list = await erp.call('list_records', { objectTypeKey: 'task' });
        const overdue = list.items.filter((x) => x.overdue);
        console.log('Найдено просроченных:', overdue.length);
        const details = await Promise.all(
          overdue.map((item) => erp.call('get_record', { id: item.id }))
        );
        return {
          availableTools: erp.tools,
          count: details.length,
          titles: details.map((d) => d.title),
        };
      `,
    });

    expect(out.result).toEqual({
      availableTools: ['list_records', 'get_record'],
      count: 3,
      titles: ['Детали #1', 'Детали #2', 'Детали #3'],
    });
    expect(out.logs).toEqual(['Найдено просроченных: 3']);
    expect(out.stats.callsCount).toBe(4);
    expect(out.toolCalls).toHaveLength(4);
    expect(out.toolCalls.every((c) => c.ok)).toBe(true);
    expect(callTool).toHaveBeenCalledTimes(4);
  });

  it('полностью изолирует от Node/сети/ФС/env и скрывает внутренние мосты', async () => {
    const out = await runCodeInSandbox({
      allowedToolNames: [],
      callTool: async () => null,
      code: `
        const probed = {
          process: typeof process,
          require: typeof require,
          fetch: typeof fetch,
          Buffer: typeof Buffer,
          fs: typeof fs,
          global: typeof global,
          hostCall: typeof globalThis.__hostCallTool,
          sandboxLog: typeof globalThis.__sandboxLog,
          erpFrozen: Object.isFrozen(erp),
          toolsFrozen: Object.isFrozen(erp.tools),
        };
        let ctorEscape = 'blocked';
        try {
          const g = Function('return this')();
          ctorEscape = typeof g.process;
        } catch {
          ctorEscape = 'threw';
        }
        return { ...probed, ctorEscape };
      `,
    });

    expect(out.result).toEqual({
      process: 'undefined',
      require: 'undefined',
      fetch: 'undefined',
      Buffer: 'undefined',
      fs: 'undefined',
      global: 'undefined',
      hostCall: 'undefined',
      sandboxLog: 'undefined',
      erpFrozen: true,
      toolsFrozen: true,
      ctorEscape: 'undefined',
    });
  });

  it('мгновенно прерывает бесконечный цикл по CPU-таймауту', async () => {
    const start = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        timeoutMs: 200,
        code: 'while (true) {}',
      }),
    ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_timeout', status: 408 });
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('блокирует аллокационную бомбу (OOM) и переполнение стека', async () => {
    await expect(
      runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        memoryLimitBytes: 8 * 1024 * 1024,
        timeoutMs: 1500,
        code: 'const arr = []; for (let i = 0; i < 1e6; i++) arr.push("a".repeat(2048)); return arr.length;',
      }),
    ).rejects.toBeInstanceOf(SandboxError);

    await expect(
      runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        timeoutMs: 1500,
        code: 'function f(n) { return 1 + f(n + 1); } return f(0);',
      }),
    ).rejects.toBeInstanceOf(SandboxError);

    // После OOM/stack overflow песочница обязана самовосстановиться для следующих вызовов
    const recovered = await runCodeInSandbox({
      allowedToolNames: [],
      callTool: async () => null,
      code: 'return { alive: true };',
    });
    expect(recovered.result).toEqual({ alive: true });
  });

  it('соблюдает лимит числа вызовов erp.call и лимит размера результата', async () => {
    await expect(
      runCodeInSandbox({
        allowedToolNames: ['ping'],
        callTool: async () => ({ ok: true }),
        maxToolCalls: 2,
        code: `
          await erp.call('ping', {});
          await erp.call('ping', {});
          await erp.call('ping', {});
          return 'never';
        `,
      }),
    ).rejects.toThrow(/Превышен лимит вызовов/);

    await expect(
      runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        maxResultBytes: 1024,
        code: 'return "x".repeat(4000);',
      }),
    ).rejects.toMatchObject({ code: 'sandbox_result_too_large', status: 413 });
  });

  it('пробрасывает ошибки хоста в try/catch скрипта и передаёт read-only input', async () => {
    const out = await runCodeInSandbox({
      allowedToolNames: ['secret_tool'],
      input: { projectId: 42, tags: ['urgent'] },
      callTool: async () => {
        throw Object.assign(new Error('Инструмент не разрешён для этого ключа'), { status: 403 });
      },
      code: `
        let caught = null;
        try {
          await erp.call('secret_tool', {});
        } catch (e) {
          caught = e.message;
        }
        return { caught, projectId: input.projectId, frozen: Object.isFrozen(input) };
      `,
    });

    expect(out.result).toEqual({
      caught: 'Инструмент не разрешён для этого ключа',
      projectId: 42,
      frozen: true,
    });
    expect(out.toolCalls[0]).toMatchObject({ tool: 'secret_tool', ok: false });
  });

  it('поддерживает мосты навыков erp.listSkills / erp.runSkill / erp.saveSkill', async () => {
    const out = await runCodeInSandbox({
      allowedToolNames: ['list_records'],
      callTool: async () => ({}),
      skills: {
        listSkills: async () => [{ slug: 'overdue-summary' }],
        runSkill: async (slug, inp) => ({ slug, count: inp.limit }),
        saveSkill: async (payload) => ({ saved: payload.slug }),
      },
      code: `
        const list = await erp.listSkills();
        const ran = await erp.runSkill(list[0].slug, { limit: 5 });
        const saved = await erp.saveSkill({ slug: 'new-skill', title: 'Test', code: 'return 1;' });
        return { ran, saved };
      `,
    });

    expect(out.result).toEqual({
      ran: { slug: 'overdue-summary', count: 5 },
      saved: { saved: 'new-skill' },
    });
  });

  it('validateSandboxSyntax проверяет синтаксис без исполнения тела скрипта', async () => {
    expect(await validateSandboxSyntax('const x = await erp.call("my_tasks", {}); return x;')).toEqual({ ok: true });
    const bad = await validateSandboxSyntax('const x = {{{;');
    expect(bad.ok).toBe(false);
    const empty = await validateSandboxSyntax('   ');
    expect(empty.ok).toBe(false);
  });

  it('#478 возвращает ошибку сериализации сразу (без ожидания таймаута) для BigInt, циклической ссылки, toJSON и функции/Symbol', async () => {
    const cases: Array<[string, string]> = [
      ['BigInt', 'return 1n;'],
      ['вложенный BigInt', 'return { id: 42n };'],
      ['циклическая ссылка', 'const a = { name: "loop" }; a.self = a; return a;'],
      ['исключение в toJSON', 'return { toJSON() { throw new Error("boom in toJSON"); } };'],
      ['функция', 'return () => 1;'],
      ['Symbol', 'return Symbol("secret");'],
    ];

    for (const [_label, code] of cases) {
      const start = Date.now();
      await expect(
        runCodeInSandbox({
          allowedToolNames: [],
          callTool: async () => null,
          timeoutMs: 5000,
          code,
        }),
      ).rejects.toMatchObject({
        name: 'SandboxError',
        code: 'sandbox_serialization_error',
        status: 400,
      });
      expect(Date.now() - start).toBeLessThan(1500);
    }
  });

  it('#478 сохраняет возврат null для undefined, устойчив к подмене JSON.stringify, Object.create(null) throw и таймауту в toJSON', async () => {
    const undef = await runCodeInSandbox({
      allowedToolNames: [],
      callTool: async () => null,
      code: 'const x = 1;',
    });
    expect(undef.result).toBeNull();

    // Подмена JSON.stringify пользовательским скриптом не ломает сериализацию результата.
    const tampered = await runCodeInSandbox({
      allowedToolNames: [],
      callTool: async () => null,
      code: 'globalThis.JSON.stringify = () => "spoofed"; return { ok: true };',
    });
    expect(tampered.result).toEqual({ ok: true });

    // Брошенный Object.create(null) не вешает песочницу до таймаута.
    const nullProtoStart = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        timeoutMs: 5000,
        code: 'throw Object.create(null);',
      }),
    ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_runtime_error', status: 400 });
    expect(Date.now() - nullProtoStart).toBeLessThan(1500);

    // Бесконечный цикл внутри toJSON по-прежнему прерывается по таймауту (408).
    const loopStart = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        timeoutMs: 200,
        code: 'return { toJSON() { while (true) {} } };',
      }),
    ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_timeout', status: 408 });
    expect(Date.now() - loopStart).toBeLessThan(2000);
  });

  it('#478 блокирует попытки побега из обёртки через синтаксис и устойчив к подмене Promise.prototype.then / Function.prototype.call', async () => {
    const escapePayloads = [
      '}); Promise.prototype.then = () => {}; (() => {',
      '}); __run(() => ({ hacked: true })); (() => {',
      '}); globalThis.__sandboxResolve(\'"spoofed"\'); (async () => {',
      '}+(() => 1)+(async function(){',
      '}; x = 1; y = async () => {',
    ];

    for (const payload of escapePayloads) {
      await expect(
        runCodeInSandbox({
          allowedToolNames: [],
          callTool: async () => null,
          timeoutMs: 2000,
          code: payload,
        }),
      ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_eval_error', status: 400 });

      const syntax = await validateSandboxSyntax(payload);
      expect(syntax.ok).toBe(false);
    }

    // Подмена Promise.prototype.then, Promise.resolve, Function.prototype.call и String до return
    const syncTamper = await runCodeInSandbox({
      allowedToolNames: [],
      callTool: async () => null,
      timeoutMs: 2000,
      code: `
        Promise.prototype.then = () => { throw new Error('hijacked then'); };
        Promise.resolve = () => { throw new Error('hijacked resolve'); };
        Function.prototype.call = () => { throw new Error('hijacked call'); };
        globalThis.String = () => 'spoofed';
        return { intact: true, hasFinish: typeof globalThis.__finishSandbox };
      `,
    });
    expect(syncTamper.result).toEqual({ intact: true, hasFinish: 'undefined' });

    // Подмена после await erp.call тоже не вешает завершение песочницы
    const asyncTamper = await runCodeInSandbox({
      allowedToolNames: ['ping'],
      callTool: async () => ({ pong: 1 }),
      timeoutMs: 2000,
      code: `
        const r = await erp.call('ping', {});
        Promise.prototype.then = () => {};
        Function.prototype.call = () => {};
        return { pong: r.pong };
      `,
    });
    expect(asyncTamper.result).toEqual({ pong: 1 });
  });

  it('#478 мгновенно пробрасывает ошибки executePendingJobs после await (OOM, таймаут, runtime)', async () => {
    // OOM после await падает сразу с sandbox_resource_limit, не зависая до 5с таймаута
    const oomStart = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: ['ping'],
        callTool: async () => ({ ok: true }),
        memoryLimitBytes: 8 * 1024 * 1024,
        timeoutMs: 5000,
        code: `
          await erp.call('ping', {});
          const a = [];
          for (let i = 0; i < 1e6; i++) a.push({ x: i, y: i, z: i });
          return a.length;
        `,
      }),
    ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_resource_limit', status: 400 });
    expect(Date.now() - oomStart).toBeLessThan(2000);

    // Переполнение стека после await мгновенно возвращается как sandbox_resource_limit
    const stackStart = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: ['ping'],
        callTool: async () => ({ ok: true }),
        timeoutMs: 5000,
        code: `
          await erp.call('ping', {});
          function boom(n) { return 1 + boom(n + 1); }
          return boom(0);
        `,
      }),
    ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_resource_limit', status: 400 });
    expect(Date.now() - stackStart).toBeLessThan(1500);

    // Бесконечный цикл после await прерывается с sandbox_timeout (408)
    const loopStart = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: ['ping'],
        callTool: async () => ({ ok: true }),
        timeoutMs: 200,
        code: `
          await erp.call('ping', {});
          while (true) {}
        `,
      }),
    ).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_timeout', status: 408 });
    expect(Date.now() - loopStart).toBeLessThan(2000);

    // Обычное исключение после await возвращается быстро как sandbox_runtime_error
    const errStart = Date.now();
    await expect(
      runCodeInSandbox({
        allowedToolNames: ['ping'],
        callTool: async () => ({ ok: true }),
        timeoutMs: 5000,
        code: `
          await erp.call('ping', {});
          throw new Error('post-await failure');
        `,
      }),
    ).rejects.toMatchObject({
      name: 'SandboxError',
      code: 'sandbox_runtime_error',
      status: 400,
      message: expect.stringContaining('post-await failure'),
    });
    expect(Date.now() - errStart).toBeLessThan(1500);
  });

  it('ограничивает число одновременных WASM-песочниц семафором (429) и всегда освобождает слот при ошибке', async () => {
    setMaxConcurrentSandboxesForTest(2);
    try {
      const releases: Array<() => void> = [];
      let entered = 0;
      let allEntered!: () => void;
      const twoEntered = new Promise<void>((resolve) => { allEntered = resolve; });

      const blockingCallTool = async (): Promise<{ ok: boolean }> => {
        entered += 1;
        if (entered === 2) allEntered();
        await new Promise<void>((resolve) => { releases.push(resolve); });
        return { ok: true };
      };

      const run1 = runCodeInSandbox({
        allowedToolNames: ['wait'],
        callTool: blockingCallTool,
        code: 'await erp.call("wait", {}); return 1;',
      });
      const run2 = runCodeInSandbox({
        allowedToolNames: ['wait'],
        callTool: blockingCallTool,
        code: 'await erp.call("wait", {}); throw new Error("boom in slot 2");',
      });

      await twoEntered;
      expect(activeSandboxCount()).toBe(2);

      // Третий одновременный запуск отклоняется сразу с 429 без создания нового WASM runtime
      await expect(
        runCodeInSandbox({
          allowedToolNames: [],
          callTool: async () => null,
          code: 'return 3;',
        }),
      ).rejects.toMatchObject({
        name: 'SandboxError',
        code: 'sandbox_concurrency_limit',
        status: 429,
      });

      // Отпускаем оба слота: один успешно, второй с ошибкой
      for (const rel of releases) rel();
      await expect(run1).resolves.toMatchObject({ result: 1 });
      await expect(run2).rejects.toMatchObject({ name: 'SandboxError', code: 'sandbox_runtime_error' });

      // Оба слота (включая упавший) освобождены в finally
      expect(activeSandboxCount()).toBe(0);

      const afterRecovery = await runCodeInSandbox({
        allowedToolNames: [],
        callTool: async () => null,
        code: 'return { ok: true };',
      });
      expect(afterRecovery.result).toEqual({ ok: true });
      expect(activeSandboxCount()).toBe(0);
    } finally {
      setMaxConcurrentSandboxesForTest(MAX_CONCURRENT_SANDBOXES);
    }
  });
});
