import type pg from 'pg';

/**
 * След в ленте записи: удаление в Корзину и возврат из неё.
 *
 * Восстановление снимало deleted_at и слало доменное record.restored, но в
 * ленту ничего не писало: открыв задачу после возврата, нельзя было узнать,
 * кто и когда её вернул (GitLab #105). Пишем рядом с «На удаление»
 * (records-delete-request.ts) тем же видом строки — system с готовым текстом.
 */
export const TRASH_TEXT = {
  deleted: 'удалил запись в Корзину',
  restored: 'восстановил запись из Корзины',
} as const;

export type TrashAction = keyof typeof TRASH_TEXT;

export async function logTrashAction(
  c: pg.PoolClient, recordId: number, actorId: number | null, action: TrashAction,
): Promise<void> {
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [recordId, actorId, TRASH_TEXT[action], JSON.stringify({ kind: 'trash', action })],
  );
}
