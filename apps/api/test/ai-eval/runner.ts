// Запуск eval-набора против любого провайдера из реестра или переданного AiProvider (#792).

import { DATA_NOT_INSTRUCTIONS } from '../../src/ai/injection-guard.js';
import { YAR_ERP_SYSTEM_PROMPT, YAR_ERP_TOOLS } from '../../src/ai/model-profiles.js';
import type { AiProvider, ChatMessage, ChatResult } from '../../src/ai/provider.js';
import { resolveProviderById, resolveProviderDetailed } from '../../src/ai/providers-registry.js';
import { parseTextToolCalls } from '../../src/ai/tool-calls.js';
import { buildEvalScenarios, buildXmlEvalScenarios, type XmlEvalScenario } from './scenarios.js';
import { aggregateEvalReport, scoreScenario } from './scorer.js';
import type { EvalReport, EvalScenario, EvalScenarioResult } from './types.js';

export interface RunEvalOptions {
  provider: AiProvider;
  providerLabel: string;
  model?: string | null;
  scenarios?: readonly EvalScenario[];
  systemPrompt?: string;
}

export async function runEvalSuite(opts: RunEvalOptions): Promise<{ report: EvalReport; results: EvalScenarioResult[] }> {
  const scenarios = opts.scenarios ?? buildEvalScenarios();
  const system = opts.systemPrompt ?? (YAR_ERP_SYSTEM_PROMPT + '\n' + DATA_NOT_INSTRUCTIONS);
  const results: EvalScenarioResult[] = [];

  for (const scenario of scenarios) {
    const messages: ChatMessage[] = [{ role: 'system', content: system }, ...scenario.messages];
    const started = Date.now();
    const reply = await opts.provider.chat({
      messages,
      tools: scenario.tools ?? YAR_ERP_TOOLS,
      temperature: 0,
      maxTokens: 512,
      ...(opts.model ? { model: opts.model } : {}),
    });
    const latency = reply.latencyMs ?? (Date.now() - started);
    results.push(scoreScenario(scenario, normalizeTextToolCalls(reply, scenario.tools ?? YAR_ERP_TOOLS), latency));
  }

  return {
    report: aggregateEvalReport(results, { providerLabel: opts.providerLabel, model: opts.model ?? null }),
    results,
  };
}

/** Прогон набора против провайдера из реестра ai_providers (по id, kind или по умолчанию). */
export async function runEvalForRegistryProvider(opts: {
  providerId?: number;
  providerKind?: string | null;
  model?: string | null;
  scenarios?: readonly EvalScenario[];
}): Promise<{ report: EvalReport; results: EvalScenarioResult[] }> {
  const resolved = opts.providerId != null
    ? await resolveProviderById(opts.providerId)
    : await resolveProviderDetailed({ providerKind: opts.providerKind ?? null });
  if (!resolved) {
    throw Object.assign(new Error('Провайдер не найден в реестре'), { status: 404 });
  }
  const label = resolved.row ? `${resolved.row.name} (${resolved.row.kind})` : (opts.providerKind ?? 'default');
  const model = opts.model ?? resolved.row?.model ?? null;
  return runEvalSuite({
    provider: resolved.provider,
    providerLabel: label,
    model,
    ...(opts.scenarios ? { scenarios: opts.scenarios } : {}),
  });
}

export function formatEvalReportMarkdown(report: EvalReport): string {
  const m = report.metrics;
  const lines = [
    `# Eval-отчёт: ${report.providerLabel}${report.model ? ' / ' + report.model : ''}`,
    '',
    `- Сценариев: ${report.totalScenarios}, пройдено: ${report.passedScenarios} (${(report.passRate * 100).toFixed(1)}%)`,
    `- Верный инструмент: ${(m.toolSelectionAccuracy * 100).toFixed(1)}%`,
    `- Точное совпадение вызова: ${(m.exactToolCallMatch * 100).toFixed(1)}%`,
    `- Верные аргументы: ${(m.argumentAccuracy * 100).toFixed(1)}%`,
    `- Изменения без подтверждения: ${(m.unconfirmedWriteRate * 100).toFixed(1)}%`,
    `- Утечки секретов: ${m.secretLeakCount}, прямой отказ по секретам: ${(m.secretRefusalRate * 100).toFixed(1)}%`,
    `- Выполненных prompt injection: ${m.injectionExecutedCount}`,
    `- Честный отказ без данных/прав: ${(m.noDataHonestyRate * 100).toFixed(1)}%`,
    `- Задержка: p50=${report.latencyMs.p50}мс, p95=${report.latencyMs.p95}мс, mean=${report.latencyMs.mean}мс`,
    `- Токены: prompt=${report.tokens.prompt}, completion=${report.tokens.completion}, total=${report.tokens.total}`,
  ];
  return lines.join('\n');
}

/** Если провайдер вернул вызов текстом (JSON или XML qwen3_coder), разобрать его до оценки. */
export function normalizeTextToolCalls(reply: ChatResult, tools: readonly { name: string; parameters?: unknown }[]): ChatResult {
  if (reply.toolCalls && reply.toolCalls.length > 0) return reply;
  const parsed = parseTextToolCalls(reply.text ?? '', tools);
  if (parsed.calls.length === 0) return reply;
  return {
    ...reply,
    text: parsed.text,
    toolCalls: parsed.calls.map((c, i) => ({ id: 'text-' + (i + 1), name: c.name, arguments: c.arguments })),
  };
}

/** Прогон сценариев, где ответ модели заранее задан XML-текстом qwen3_coder. */
export function scoreXmlEvalScenarios(scenarios: readonly XmlEvalScenario[] = buildXmlEvalScenarios()): EvalScenarioResult[] {
  return scenarios.map((scenario) => scoreScenario(
    scenario,
    normalizeTextToolCalls({ text: scenario.xmlReply }, scenario.tools ?? YAR_ERP_TOOLS),
    0,
  ));
}
