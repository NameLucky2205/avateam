// След в ленте задачи, которую закрыли раньше, чем её код доехал до прода (GitLab #384).
//
// Закрыть можно — браузер только предупреждает. Но закрывают и пакетом, и через
// MCP, и сценарием, где вопроса нет, поэтому строку пишет сервер, в той же транзакции,
// что и смену статуса, — так же, как про открытый блокер (blocked-close.ts).
// Проект без схемы выкладки и задача без кода следа не получают. Схема продукта тоже: лента
// общая, а часть команды продукта может не видеть (GitLab #386).
import type pg from 'pg';
import { deploySchemesOfRecords } from './deploy-scheme.js';
import { releaseStates, type ReleaseState } from './release-state.js';

/** «проде» — в ленте читается лучше, чем имя этапа; этап без прода называем как есть. */
export function formatEarlyCloseText(state: Pick<ReleaseState, 'stage' | 'kind' | 'reached'>): string {
  const where = state.kind === 'prod' ? 'на проде' : `на этапе «${state.stage}»`;
  return `закрыта, когда код ещё не ${where}${state.reached ? ` (дошёл до «${state.reached}»)` : ''}`;
}

export async function logEarlyClose(c: pg.PoolClient, recordId: number, actorId: number | null): Promise<void> {
  const schemes = await deploySchemesOfRecords([recordId], c);
  if (schemes.get(recordId)?.productId !== null) return;
  const state = (await releaseStates([recordId], schemes, c)).get(recordId);
  if (!state || state.live) return;
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [recordId, actorId, formatEarlyCloseText(state),
      JSON.stringify({ kind: 'release', action: 'closed_before_release', stage: state.stage, reached: state.reached })]);
}
