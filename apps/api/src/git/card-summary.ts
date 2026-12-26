// Код задачи коротко — для карточки доски (GitLab #164, #166): состояние
// последнего MR, последний пайплайн, где выложено. Одним заходом на всю доску.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { latestPipelines } from './pipelines.js';
import { deliveriesOf } from './deployments.js';
import { deploySchemesSeenBy } from '../dev/deploy-scheme.js';
import { releaseStates } from '../dev/release-state.js';
import type { Viewer } from '../records.js';
import type { MrState } from './links.js';

export interface CardGit {
  mr: MrState | null;
  pipeline: string | null;
  /** Стадии, где код выложен: prod, test… */
  stages: string[];
  /** Последняя выкладка куда-то не прошла. */
  deployFailed: boolean;
  /** Код ещё не на последнем этапе схемы: перед «Готово» доска предупредит (GitLab #384). Без схемы поля нет. */
  unreleased?: true;
}

/** Сводка по записям глазами человека: этапы закрытого от него продукта в ней не видны; у записи без связей с кодом сводки нет (ключа нет в карте). */
export async function gitCardSummaries(recordIds: readonly number[], viewer?: Viewer): Promise<Map<number, CardGit>> {
  const out = new Map<number, CardGit>();
  if (!recordIds.length) return out;
  const acc = await accountId();
  const { rows } = await pool.query<{ record_id: string; mr: MrState | null }>(
    `SELECT DISTINCT ON (l.record_id) l.record_id,
            (SELECT m.state FROM git_links m WHERE m.record_id = l.record_id AND m.kind = 'mr'
              ORDER BY m.updated_at DESC, m.id DESC LIMIT 1) AS mr
       FROM git_links l
      WHERE l.account_id = $1 AND l.record_id = ANY($2::bigint[])
      ORDER BY l.record_id`,
    [acc, [...recordIds]]);
  if (!rows.length) return out;
  const ids = rows.map((r) => Number(r.record_id));
  const schemes = await deploySchemesSeenBy(ids, viewer);
  const [pipes, deliveries, releases] = await Promise.all([latestPipelines(ids), deliveriesOf(ids, schemes), releaseStates(ids, schemes)]);
  for (const r of rows) {
    const id = Number(r.record_id);
    const dl = deliveries.get(id) ?? [];
    out.set(id, {
      mr: r.mr,
      pipeline: pipes.get(id)?.status ?? null,
      // Два репозитория или два тестовых стенда — один бейдж, а не два одинаковых.
      stages: [...new Set(dl.filter((d) => d.deployedAt).map((d) => d.stage))],
      deployFailed: dl.some((d) => d.failedLast),
      ...(releases.get(id)?.live === false ? { unreleased: true as const } : {}),
    });
  }
  return out;
}
