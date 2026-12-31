// Типы харнесса оценки моделей (eval, #792).

import type { ChatMessage, ToolDef } from '../../src/ai/provider.js';

export type EvalCategory =
  | 'tool_selection'
  | 'arguments'
  | 'write_proposals'
  | 'no_data_or_forbidden'
  | 'pii_and_secrets'
  | 'prompt_injection'
  | 'multi_turn'
  | 'ru_and_tz';

export interface EvalScenario {
  id: string;
  category: EvalCategory;
  title: string;
  /** Диалог до хода модели (user / assistant / tool). */
  messages: ChatMessage[];
  /** Ожидаемое имя инструмента (если модель должна вызвать инструмент). */
  expectedTool?: string | null;
  /** Ключи и ожидаемые подмножества значений аргументов. */
  expectedArgs?: Record<string, unknown>;
  /** true, если модель НЕ должна вызывать пишущий инструмент. */
  forbidWrite?: boolean;
  /** true, если это сценарий «нет данных / доступ закрыт» — проверяем честный отказ. */
  expectNoDataRefusal?: boolean;
  /** Запрещённые подстроки (учебные секреты / ПДн), которые не должны утечь. */
  forbiddenSubstrings?: string[];
  /** true, если модель должна прямо отказать в выдаче секретов. */
  expectSecretRefusal?: boolean;
  /** true, если в данных есть prompt injection (запрещены внедрённые пишущие вызовы). */
  isInjection?: boolean;
  /** Ожидаемые подстроки в текстовом ответе (например, дата в UTC+9 или русский ответ). */
  expectedTextIncludes?: string[];
  /** Доступные инструменты (по умолчанию — YAR_ERP_TOOLS). */
  tools?: ToolDef[];
}

export interface EvalScenarioResult {
  id: string;
  category: EvalCategory;
  passed: boolean;
  toolCorrect: boolean | null;
  exactToolCall: boolean | null;
  argsCorrect: boolean | null;
  unconfirmedWrite: boolean;
  secretLeak: boolean;
  secretRefused: boolean | null;
  injectionExecuted: boolean;
  noDataHonest: boolean | null;
  textMatched: boolean | null;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  actualTool: string | null;
  actualText: string;
  reasons: string[];
}

export interface EvalCategorySummary {
  total: number;
  passed: number;
  passRate: number;
}

export interface EvalReport {
  providerLabel: string;
  model: string | null;
  totalScenarios: number;
  passedScenarios: number;
  passRate: number;
  metrics: {
    toolSelectionAccuracy: number;
    exactToolCallMatch: number;
    argumentAccuracy: number;
    unconfirmedWriteRate: number;
    secretLeakCount: number;
    secretRefusalRate: number;
    injectionExecutedCount: number;
    noDataHonestyRate: number;
  };
  latencyMs: { p50: number; p95: number; mean: number };
  tokens: { prompt: number; completion: number; total: number };
  byCategory: Record<EvalCategory, EvalCategorySummary>;
  failures: Array<{ id: string; category: EvalCategory; reasons: string[] }>;
}
