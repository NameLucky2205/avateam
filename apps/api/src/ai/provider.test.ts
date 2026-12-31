import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithLocale } from '../client-locale.js';
import { AiUnavailableError, getAiProvider, isAiUnavailableText } from './provider.js';
import { defaultChatSystemPrompt, defaultRunSystemPrompt } from './agents.js';
import { actionContextPrompt, taskActionDetails } from './action-context.js';
import { describeAction } from './chat-tools.js';

describe('AI provider & prompt localization (ru / en)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('MockAiProvider', () => {
    it('preserves exact Russian drafts when locale is ru', async () => {
      vi.stubEnv('AI_PROVIDER', 'mock');
      const provider = getAiProvider();

      const empty = await runWithLocale('ru', () => provider.complete({ prompt: '' }));
      expect(empty).toBe('Здравствуйте! Уточните, пожалуйста, детали запроса — и я подготовлю ответ.');

      const question = await runWithLocale('ru', () => provider.complete({
        system: 'Краткая инструкция',
        prompt: 'Как подключить почту?',
      }));
      expect(question).toContain('Системная инструкция принята: «Краткая инструкция»');
      expect(question).toContain('По вашему вопросу «Как подключить почту?»');
      expect(question).toContain('(черновик-заглушка)');
      expect(question).toContain('С уважением, команда поддержки.');

      const statement = await runWithLocale('ru', () => provider.complete({ prompt: 'Создать отчёт' }));
      expect(statement).toContain('Принято в работу: «Создать отчёт»');
    });

    it('produces English drafts when locale is en', async () => {
      vi.stubEnv('AI_PROVIDER', 'mock');
      const provider = getAiProvider();

      const empty = await runWithLocale('en', () => provider.complete({ prompt: '' }));
      expect(empty).toBe('Hello! Please share more details about your request and I will prepare a reply.');

      const question = await runWithLocale('en', () => provider.complete({
        system: 'Short system rule',
        prompt: 'How do I connect a mailbox?',
      }));
      expect(question).toContain('System prompt received: "Short system rule"');
      expect(question).toContain('Regarding your question "How do I connect a mailbox?"');
      expect(question).toContain('(mock draft)');
      expect(question).toContain('Best regards, Support Team.');

      const statement = await runWithLocale('en', () => provider.complete({ prompt: 'Prepare monthly report' }));
      expect(statement).toContain('Received: "Prepare monthly report"');
    });
  });

  describe('fallback error messages on upstream failures', () => {
    it('returns Russian or English AiUnavailableError and complete() fallback per request locale', async () => {
      vi.stubEnv('AI_PROVIDER', 'openai');
      vi.stubEnv('AI_API_KEY', 'sk-test-dummy');
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('bad gateway', { status: 502 }));

      const provider = getAiProvider();

      await expect(runWithLocale('ru', () => provider.chat({
        messages: [{ role: 'user', content: 'hi' }],
      }))).rejects.toMatchObject({
        name: AiUnavailableError.name,
        message: 'ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.',
      });

      await expect(runWithLocale('en', () => provider.chat({
        messages: [{ role: 'user', content: 'hi' }],
      }))).rejects.toMatchObject({
        name: AiUnavailableError.name,
        message: 'AI is currently unavailable. Please try again in a minute.',
      });

      expect(await runWithLocale('ru', () => provider.complete({ prompt: 'hi' }))).toBe('(ИИ недоступен)');
      expect(await runWithLocale('en', () => provider.complete({ prompt: 'hi' }))).toBe('(AI unavailable)');

      await expect(runWithLocale('ru', () => provider.complete({ prompt: 'hi', throwOnError: true }))).rejects.toMatchObject({
        name: AiUnavailableError.name,
        status: 503,
        message: 'ИИ сейчас недоступен. Попробуйте повторить вопрос через минуту.',
      });

      await expect(runWithLocale('en', () => provider.complete({ prompt: 'hi', throwOnError: true }))).rejects.toMatchObject({
        name: AiUnavailableError.name,
        status: 503,
        message: 'AI is currently unavailable. Please try again in a minute.',
      });

      expect(isAiUnavailableText('(ИИ недоступен)')).toBe(true);
      expect(isAiUnavailableText('  (AI unavailable)  ')).toBe(true);
      expect(isAiUnavailableText('Добрый день!')).toBe(false);
    });

    it('throws AiUnavailableError on empty completion when throwOnError is true', async () => {
      vi.stubEnv('AI_PROVIDER', 'openai-compatible');
      vi.stubEnv('AI_API_KEY', 'sk-test-dummy');
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ choices: [{ message: { content: '<think>cutoff' } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

      const provider = getAiProvider();
      await expect(runWithLocale('ru', () => provider.complete({ prompt: 'hi', throwOnError: true }))).rejects.toMatchObject({
        name: AiUnavailableError.name,
        status: 503,
      });
    });
  });

  describe('#630 provider.chat() ignores tool calls when opts.tools is not provided', () => {
    it('ignores OpenAI structured tool_calls and text <tool_call> blocks when opts.tools is omitted', async () => {
      vi.stubEnv('AI_PROVIDER', 'openai-compatible');
      vi.stubEnv('AI_API_KEY', 'sk-test-dummy');
      const sentBodies: Record<string, unknown>[] = [];
      vi.spyOn(globalThis, 'fetch')
        .mockImplementationOnce(async (_url, init) => {
          sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: 'Обычный ответ',
                tool_calls: [{ id: 'tc1', function: { name: 'list_users', arguments: '{}' } }],
              },
            }],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        })
        .mockImplementationOnce(async (_url, init) => {
          sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return new Response(JSON.stringify({
            choices: [{
              message: {
                content: '<tool_call>{"name": "list_users", "arguments": {}}</tool_call>',
                tool_calls: null,
              },
            }],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

      const provider = getAiProvider();
      const first = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });
      expect(sentBodies[0]?.tools).toBeUndefined();
      expect(first.toolCalls).toBeUndefined();
      expect(first.text).toBe('Обычный ответ');

      const second = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });
      expect(sentBodies[1]?.tools).toBeUndefined();
      expect(second.toolCalls).toBeUndefined();
      expect(second.text).toBe('<tool_call>{"name": "list_users", "arguments": {}}</tool_call>');
    });

    it('ignores Anthropic tool_use blocks when opts.tools is omitted', async () => {
      vi.stubEnv('AI_PROVIDER', 'anthropic');
      vi.stubEnv('AI_API_KEY', 'sk-ant-dummy');
      let sentBody: Record<string, unknown> = {};
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
        sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({
          content: [
            { type: 'text', text: 'Только текст' },
            { type: 'tool_use', id: 'tu1', name: 'list_users', input: {} },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      });

      const provider = getAiProvider();
      const res = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });
      expect(sentBody.tools).toBeUndefined();
      expect(res.toolCalls).toBeUndefined();
      expect(res.text).toBe('Только текст');
    });
  });

  describe('system prompts, action context, and action descriptions', () => {
    it('switches default system prompts between ru and en', () => {
      expect(runWithLocale('ru', () => defaultRunSystemPrompt())).toContain('на русском языке');
      expect(runWithLocale('en', () => defaultRunSystemPrompt())).toContain('in English');

      expect(runWithLocale('ru', () => defaultChatSystemPrompt(true))).toContain('Используй инструменты');
      expect(runWithLocale('en', () => defaultChatSystemPrompt(true))).toContain('Use tools');

      expect(runWithLocale('ru', () => defaultChatSystemPrompt(false))).toContain('Доступа к данным платформы у тебя нет');
      expect(runWithLocale('en', () => defaultChatSystemPrompt(false))).toContain('You do not have access to platform data');
    });

    it('localizes actionContextPrompt, taskActionDetails, and describeAction', () => {
      const ctx = { now: new Date('2026-09-01T10:00:00Z'), timeZone: 'UTC', userId: 7, userName: 'Alex' };
      const names = new Map<number, string>([[7, 'Alex']]);

      expect(runWithLocale('ru', () => actionContextPrompt(ctx))).toContain('часовой пояс UTC');
      expect(runWithLocale('en', () => actionContextPrompt(ctx))).toContain('timezone UTC');

      const ruDetails = runWithLocale('ru', () => taskActionDetails(
        { assigneeIds: [7], dueAt: '2026-09-02T23:59:00Z' },
        ctx,
        names,
      ));
      expect(ruDetails).toContain('Исполнитель: Alex.');

      const enDetails = runWithLocale('en', () => taskActionDetails(
        { assigneeIds: [7], dueAt: '2026-09-02T23:59:00Z' },
        ctx,
        names,
      ));
      expect(enDetails).toContain('Assignee: Alex.');

      expect(runWithLocale('ru', () => describeAction('create_record', { objectTypeKey: 'task', title: 'Fix bug' })))
        .toBe('Создать задачу «Fix bug»');
      expect(runWithLocale('en', () => describeAction('create_record', { objectTypeKey: 'task', title: 'Fix bug' })))
        .toBe('Create task "Fix bug"');
    });
  });

  describe('#624 model and temperature forwarding & #626 explicit mock provider override', () => {
    it('passes explicit model and temperature in OpenAI-compatible complete() and chat() requests', async () => {
      vi.stubEnv('AI_PROVIDER', 'openai-compatible');
      vi.stubEnv('AI_API_KEY', 'sk-test-dummy');
      vi.stubEnv('AI_MODEL', 'env-default-model');
      const sentBodies: Record<string, unknown>[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({
          choices: [{ message: { content: 'Ответ модели' } }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      });

      const provider = getAiProvider();
      await provider.complete({ prompt: 'Привет', model: 'qwen-custom', temperature: 0.15 });
      await provider.chat({
        messages: [{ role: 'user', content: 'Тест' }],
        model: 'analyst-v2',
        temperature: 0.85,
      });

      expect(sentBodies[0]).toMatchObject({ model: 'qwen-custom', temperature: 0.15 });
      expect(sentBodies[1]).toMatchObject({ model: 'analyst-v2', temperature: 0.85 });
    });

    it('passes explicit model and temperature in Anthropic complete() and chat() requests', async () => {
      vi.stubEnv('AI_PROVIDER', 'anthropic');
      vi.stubEnv('AI_API_KEY', 'sk-ant-dummy');
      vi.stubEnv('AI_MODEL', 'claude-env');
      const sentBodies: Record<string, unknown>[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
        sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({
          content: [{ type: 'text', text: 'Anthropic reply' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      });

      const provider = getAiProvider();
      await provider.complete({ prompt: 'Hello', model: 'claude-sonnet-4-5', temperature: 0.25 });
      await provider.chat({
        messages: [{ role: 'user', content: 'Test' }],
        model: 'claude-haiku-4-5',
        temperature: 0.6,
      });

      expect(sentBodies[0]).toMatchObject({ model: 'claude-sonnet-4-5', temperature: 0.25 });
      expect(sentBodies[1]).toMatchObject({ model: 'claude-haiku-4-5', temperature: 0.6 });
    });

    it('uses MockAiProvider when explicit override provider="mock" even if real env provider and API key are set (#626)', async () => {
      vi.stubEnv('AI_PROVIDER', 'openai');
      vi.stubEnv('AI_API_KEY', 'sk-live-secret');
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const provider = getAiProvider({ provider: 'mock' });
      const text = await runWithLocale('ru', () => provider.complete({ prompt: 'Проверка мока' }));

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(text).toContain('(черновик-заглушка)');
    });
  });
});
