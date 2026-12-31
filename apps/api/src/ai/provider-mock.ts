// Офлайн-заглушка вместо реальной модели.
import { requestLocale } from '../client-locale.js';
import type { AiProvider, ChatOptions, ChatResult } from './provider.js';

// ─────────────────────────────────────────────────────────────────────────
// Мок-провайдер (офлайн, детерминированный — поведение сохранено)
// ─────────────────────────────────────────────────────────────────────────

/**
 * Мок-провайдер: работает офлайн и детерминированно, без сетевых вызовов.
 * Формирует осмысленный русский черновик из промпта — полезно для демо и тестов.
 */
export class MockAiProvider implements AiProvider {
  async complete(opts: { system?: string; prompt?: string; maxTokens?: number }): Promise<string> {
    const raw = (opts.prompt ?? '').trim();
    /*
     * Системный промпт мок обязан показать, а не проглотить.
     *
     * Тест-площадка нужна, чтобы проверить настройку до того, как за ответы
     * начнут платить. Мок отвечал одинаково при любом системном промпте — и
     * проверить, доехал ли он до провайдера, было нечем: человек правил
     * инструкцию, видел тот же ответ и решал, что промпт не применяется.
     */
    const system = (opts.system ?? '').trim();
    const clippedSystem = system.length > 120 ? `${system.slice(0, 120).trimEnd()}…` : system;

    if (requestLocale() === 'en') {
      const systemLine = system ? `System prompt received: "${clippedSystem}"\n\n` : '';
      if (raw.length === 0) {
        return `${systemLine}Hello! Please share more details about your request and I will prepare a reply.`;
      }
      const excerpt = raw.length > 160 ? `${raw.slice(0, 160).trimEnd()}…` : raw;
      const isQuestion = /[?？]\s*$/.test(raw) || /\b(how|why|when|where|what|who|which|can|could|should|is|are|do|does)\b/i.test(raw);
      const body = isQuestion
        ? `Regarding your question "${excerpt}": I suggest clarifying the details and preparing a thorough answer. (mock draft)`
        : `Received: "${excerpt}". I have noted the core request and suggest proceeding with the next steps. (mock draft)`;
      return `${systemLine}${body}\n\nBest regards, Support Team.`;
    }

    const systemLine = system ? `Системная инструкция принята: «${clippedSystem}»\n\n` : '';

    if (raw.length === 0) {
      return `${systemLine}Здравствуйте! Уточните, пожалуйста, детали запроса — и я подготовлю ответ.`;
    }

    // Берём короткую выдержку из промпта, чтобы черновик «цитировал» исходный текст.
    const excerpt = raw.length > 160 ? `${raw.slice(0, 160).trimEnd()}…` : raw;
    const isQuestion = /[?？]\s*$/.test(raw) || /\b(как|почему|когда|где|что|кто|сколько)\b/i.test(raw);

    const body = isQuestion
      ? `По вашему вопросу «${excerpt}»: предварительно предлагаю уточнить детали и подготовить развёрнутый ответ. (черновик-заглушка)`
      : `Принято в работу: «${excerpt}». Зафиксировал суть обращения и предлагаю двигаться дальше. (черновик-заглушка)`;

    return `${systemLine}${body}\n\nС уважением, команда поддержки.`;
  }

  /**
   * Мок не вызывает реальные инструменты: берёт последний пользовательский запрос
   * и формирует текстовый черновик через complete(). Совместимо с циклом агента.
   */
  async chat(opts: ChatOptions): Promise<ChatResult> {
    const lastUser = [...opts.messages].reverse().find((m) => m.role === 'user');
    const system = opts.messages.find((m) => m.role === 'system')?.content;
    const text = await this.complete({
      ...(system ? { system } : {}),
      prompt: lastUser?.content ?? '',
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
    });
    return { text };
  }
}
