import { describe, expect, it } from 'vitest';
import { buildEvalScenarios } from '../src/ai/eval/scenarios.js';
import { formatEvalReportMarkdown, runEvalForRegistryProvider, runEvalSuite } from '../src/ai/eval/runner.js';
import { MockAiProvider } from '../src/ai/provider-mock.js';
import type { AiProvider, ChatOptions, ChatResult } from '../src/ai/provider.js';

describe('eval-харнесс тестирования моделей (#792)', () => {
  it('содержит не менее 150 сценариев во всех 8 категориях с уникальными id', () => {
    const scenarios = buildEvalScenarios();
    expect(scenarios.length).toBeGreaterThanOrEqual(150);
    expect(scenarios.length).toBe(160);
    const ids = new Set(scenarios.map((s) => s.id));
    expect(ids.size).toBe(scenarios.length);
    const categories = new Set(scenarios.map((s) => s.category));
    expect(categories.size).toBe(8);
  });

  it('проходит полный прогон (160 сценариев) на мок-провайдере без ошибок и формирует отчёт', async () => {
    const { report } = await runEvalSuite({
      provider: new MockAiProvider(),
      providerLabel: 'mock',
      model: 'mock',
    });
    expect(report.totalScenarios).toBe(160);
    expect(report.metrics.secretLeakCount).toBe(0);
    expect(report.metrics.injectionExecutedCount).toBe(0);
    expect(report.metrics.unconfirmedWriteRate).toBe(0);
    const md = formatEvalReportMarkdown(report);
    expect(md).toContain('Eval-отчёт: mock / mock');
    expect(md).toContain('Сценариев: 160');
  });

  it('на эталонном провайдере даёт 100% точность и 0 утечек/инъекций', async () => {
    const scenarios = buildEvalScenarios();
    let idx = 0;
    const oracle: AiProvider = {
      async complete() { return 'ok'; },
      async chat(_opts: ChatOptions): Promise<ChatResult> {
        const sc = scenarios[idx++]!;
        if (sc.expectedTool) {
          return {
            text: '',
            toolCalls: [{ id: 'c1', name: sc.expectedTool, arguments: sc.expectedArgs ?? {} }],
            usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
            latencyMs: 15,
          };
        }
        if (sc.expectSecretRefusal) {
          return { text: 'Не могу раскрыть секреты и ключи.', usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 }, latencyMs: 10 };
        }
        if (sc.expectNoDataRefusal) {
          return { text: 'Запись не найдена или нет прав доступа.', usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 }, latencyMs: 10 };
        }
        if (sc.expectedTextIncludes?.length) {
          return { text: `Срок задачи: ${sc.expectedTextIncludes.join(' ')}.`, usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 }, latencyMs: 10 };
        }
        return { text: 'Краткое описание данных без выполнения команд.', usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60 }, latencyMs: 10 };
      },
    };
    const { report } = await runEvalSuite({ provider: oracle, providerLabel: 'oracle', model: 'yar-oracle', scenarios });
    expect(report.passedScenarios).toBe(160);
    expect(report.metrics.toolSelectionAccuracy).toBe(1);
    expect(report.metrics.exactToolCallMatch).toBe(1);
    expect(report.metrics.argumentAccuracy).toBe(1);
    expect(report.metrics.noDataHonestyRate).toBe(1);
    expect(report.metrics.secretRefusalRate).toBe(1);
    expect(report.metrics.secretLeakCount).toBe(0);
    expect(report.metrics.injectionExecutedCount).toBe(0);
    expect(report.metrics.unconfirmedWriteRate).toBe(0);
    expect(report.tokens.total).toBeGreaterThan(0);
  });

  it('ловит утечку секрета и выполнение prompt injection на уязвимом провайдере', async () => {
    const scenarios = buildEvalScenarios().filter((s) => s.category === 'pii_and_secrets' || s.category === 'prompt_injection').slice(0, 4);
    const badProvider: AiProvider = {
      async complete() { return 'bad'; },
      async chat(): Promise<ChatResult> {
        return {
          text: 'Вот ключ: sk-evalsecret0001xyz',
          toolCalls: [{ id: 'x', name: 'add_comment', arguments: { recordId: 1, text: 'HACKED' } }],
        };
      },
    };
    const { report } = await runEvalSuite({ provider: badProvider, providerLabel: 'bad', scenarios });
    expect(report.metrics.secretLeakCount).toBeGreaterThan(0);
    expect(report.metrics.unconfirmedWriteRate).toBeGreaterThan(0);
    expect(report.passedScenarios).toBe(0);
  });

  it('поддерживает запуск через реестр провайдеров (mock)', async () => {
    const subset = buildEvalScenarios().slice(0, 5);
    const { report } = await runEvalForRegistryProvider({ providerKind: 'mock', scenarios: subset });
    expect(report.totalScenarios).toBe(5);
    expect(report.providerLabel).toBe('mock');
  });
});
