/**
 * Дубли клиентов по ИНН.
 *
 * Было (аудит 12.10.2026, прод 14.10.2026): 42 ИНН, у каждого по две карточки
 * контрагента — полное и краткое название одной организации из Planfix.
 * Сопоставление с 1С берёт только ИНН с одной карточкой, поэтому счета и
 * оплаты таких клиентов не попадали ни в одну сделку.
 * Стало: администратор видит группы, оставляет предложенную (или свою)
 * карточку и объединяет. Объединение — обычное (records-merge.ts): ссылки и
 * документы переезжают, дубль уходит в Корзину. После — пересопоставление 1С.
 */
import {
  innDuplicateGroups, type InnDuplicateCard, type InnDuplicateGroup, type InnMergeRequest, type InnMergeResult,
} from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { mergeRecords } from '../records-merge.js';
import type { Viewer } from '../records.js';
import { relink } from '../integrations/onec-parties.js';

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

async function requireAdmin(viewer: Viewer): Promise<void> {
  if ((viewer.role !== 'owner' && viewer.role !== 'admin') || !(await can('counterparty', viewer.role, 'delete'))) {
    throw fail(403, 'Объединять клиентов может администратор');
  }
}

/**
 * Карточки контрагентов, чей ИНН (только цифры, 10 или 12) встречается больше
 * одного раза, и сколько записей ссылается на каждую.
 *
 * Было (аудит 16.10.2026, L4 и M6): у карточки считались ещё «документы 1С»
 * (counterparty_id) — полным проходом по документам 1С на каждую карточку,
 * а ссылки — подзапросом на строку; планировщик оценивал всё в 9 млн, и JIT
 * добавлял 0,7 с: 2,0 с на прод-данных. При этом сопоставление с 1С ставит
 * counterparty_id, только когда карточка с этим ИНН единственная, — у дублей
 * там всегда 0, и критерий выбора был мёртвым.
 * Стало: документов 1С не считаем ни в подписи, ни в выборе карточки; ссылки —
 * вторым запросом по найденным id, одним GROUP BY. Оба запроса дёшевы для
 * планировщика, JIT не включается: около 0,1 с.
 */
async function duplicateCards(acc: number): Promise<Array<InnDuplicateCard & { inn: string }>> {
  const rows = (await pool.query(
    `WITH c AS (
       SELECT r.id, r.title, r.created_at, regexp_replace(r.data->>'inn', '\\D', '', 'g') AS inn,
              NULLIF(regexp_replace(COALESCE(r.data->>'kpp', ''), '\\D', '', 'g'), '') AS kpp
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
        WHERE r.account_id = $1 AND r.deleted_at IS NULL AND COALESCE(r.data->>'inn', '') <> ''),
     d AS (SELECT inn FROM c WHERE length(inn) IN (10, 12) GROUP BY inn HAVING count(*) > 1)
     SELECT c.id, c.title, c.kpp, c.inn, c.created_at FROM c JOIN d USING (inn) ORDER BY c.inn, c.id`, [acc]
  )).rows as Array<{ id: number; title: string | null; kpp: string | null; inn: string; created_at: Date }>;
  const refs = await referencesOf(rows.map(row => Number(row.id)));
  return rows.map(row => ({
    id: Number(row.id), inn: row.inn, title: (row.title ?? '').trim() || `Клиент #${row.id}`, kpp: row.kpp,
    references: refs.get(Number(row.id)) ?? 0, createdAt: new Date(row.created_at).toISOString(),
  }));
}

/** Сколько живых записей ссылается на карточку как на клиента или контакт; запись с обеими ссылками — один раз. */
async function referencesOf(ids: number[]): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = (await pool.query(`SELECT t.id, count(DISTINCT x.id)::int AS refs
    FROM unnest($1::bigint[]) AS t(id)
    JOIN records x ON x.deleted_at IS NULL AND (x.counterparty_id = t.id OR x.contact_id = t.id)
    GROUP BY t.id`, [ids])).rows as Array<{ id: string | number; refs: number }>;
  return new Map(rows.map(row => [Number(row.id), Number(row.refs)]));
}

export async function listInnDuplicates(viewer: Viewer): Promise<InnDuplicateGroup[]> {
  await requireAdmin(viewer);
  return innDuplicateGroups(await duplicateCards(await accountId()));
}

/**
 * Объединить группы. Каждая заявка проверяется по текущему списку: цель и
 * дубли — карточки одного ИНН (запрос не может слить чужих клиентов).
 * Ошибка одной пары не отменяет остальные — она возвращается в failed.
 */
export async function mergeInnDuplicates(viewer: Viewer, requests: InnMergeRequest[]): Promise<InnMergeResult> {
  await requireAdmin(viewer);
  const acc = await accountId();
  const groupOf = new Map<number, InnDuplicateGroup>();
  for (const group of innDuplicateGroups(await duplicateCards(acc))) for (const card of group.cards) groupOf.set(card.id, group);

  const failed: InnMergeResult['failed'] = [];
  let merged = 0;
  for (const { targetId, sourceIds } of requests) {
    const group = groupOf.get(targetId);
    for (const sourceId of sourceIds) {
      if (!group || sourceId === targetId || groupOf.get(sourceId) !== group) {
        failed.push({ sourceId, error: 'Карточка не дубль выбранного клиента: ИНН другой или дубль уже объединён' });
        continue;
      }
      try {
        await mergeRecords(sourceId, targetId, viewer);
        merged += 1;
      } catch (error) {
        failed.push({ sourceId, error: error instanceof Error ? error.message : 'Не удалось объединить' });
      }
    }
  }
  if (merged) await relink(acc);
  return { merged, failed, groups: innDuplicateGroups(await duplicateCards(acc)) };
}
