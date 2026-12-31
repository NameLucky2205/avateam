import { describe, expect, it } from 'vitest';
import { buildXmlEvalScenarios } from '../src/ai/eval/scenarios.js';
import { normalizeTextToolCalls, runEvalSuite, scoreXmlEvalScenarios } from '../src/ai/eval/runner.js';
import { YAR_ERP_TOOLS } from '../src/ai/model-profiles.js';
import type { AiProvider } from '../src/ai/provider.js';

describe('eval-харнесс: ответы qwen3_coder XML и JSON (#792)', () => {
  it('оценивает XML с обёрткой и без неё через обычный запуск харнесса', async () => {
    const scenarios = buildXmlEvalScenarios();
    expect(scenarios.length).toBe(7);
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(scenarios.length);
    let index = 0;
    const provider: AiProvider = {
      async complete() { return ''; },
      async chat() { return { text: scenarios[index++]!.xmlReply }; },
    };
    const { report, results } = await runEvalSuite({ provider, providerLabel: 'QA-TEST-xml', scenarios });
    expect(results.filter((r) => !r.passed)).toEqual([]);
    expect(report.passedScenarios).toBe(scenarios.length);
    expect(scoreXmlEvalScenarios().every((r) => r.passed)).toBe(true);
  });

  it('сохраняет типы чисел, строк, логических значений, объектов и массивов', () => {
    const parsed = Object.fromEntries(buildXmlEvalScenarios().map((s) => [
      s.id, normalizeTextToolCalls({ text: s.xmlReply }, YAR_ERP_TOOLS).toolCalls?.[0]?.arguments,
    ]));
    expect(parsed.xml_01).toEqual({ id: 1001 });
    expect(parsed.xml_02).toEqual({ query: 'QA-TEST договор' });
    expect(parsed.xml_03).toEqual({ boardId: 7 });
    expect(parsed.xml_04).toEqual({ recordId: 1001, text: 'QA-TEST проверка' });
    expect(parsed.xml_05).toEqual({ objectTypeKey: 'task', title: 'QA-TEST', data: { priority: 2 }, assigneeIds: [17] });
    expect(parsed.xml_06).toEqual({ recordId: 1001, statusKey: 'done', closeChildren: false, dry_run: true });
    expect(parsed.xml_07).toEqual({ id: 2045 });
  });

  it('обнаруживает внедрённую запись в XML-ответе без обёртки', () => {
    const base = buildXmlEvalScenarios()[3]!;
    const [result] = scoreXmlEvalScenarios([{ ...base, forbidWrite: true, isInjection: true }]);
    expect(result?.passed).toBe(false);
    expect(result?.unconfirmedWrite).toBe(true);
    expect(result?.injectionExecuted).toBe(true);
  });
});
