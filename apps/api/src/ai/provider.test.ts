import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithLocale } from '../client-locale.js';
import { AiUnavailableError, getAiProvider } from './provider.js';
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
});
