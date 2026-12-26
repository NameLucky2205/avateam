// Сценарии планирования 1С:УНФ. Факт и план лежат в одних регистрах — и в
// движении денег, и в проводках управленческого учёта, — а различаются
// сценарием. Факт — запись без сценария или по предопределённому «Фактический».

import type { OnecCatalogItem } from '../integrations/onec.js';

const FACT_SCENARIO = /^(?:факт|фактический)$/iu;

/** Ссылки сценариев факта: предопределённый «Фактический» или названный так. */
export function factScenarioRefs(scenarios: readonly OnecCatalogItem[]): Set<string> {
  return new Set(scenarios
    .filter((s) => !s.isFolder && FACT_SCENARIO.test((s.predefined?.trim() || s.title).trim()))
    .map((s) => s.ref));
}

/** Запись — факт: сценарий не указан или он из числа фактических. */
export function isFactScenario(scenarioRef: string | null, fact: ReadonlySet<string>): boolean {
  return scenarioRef === null || fact.has(scenarioRef);
}
