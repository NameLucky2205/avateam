/**
 * Кто вправе вести обращение: отвечать клиенту и менять статус.
 *
 * Было (аудит 16.10.2026): ответить клиенту, сменить статус или закрыть
 * обращение мог любой сотрудник с правом правки типа — даже когда обращение
 * уже взял другой. Клиент получал ответы от двух людей вразнобой, а
 * исполнитель узнавал, что его обращение закрыли, из ленты.
 *
 * У назначенного обращения одинаковые права у всех исполнителей (assignee),
 * владельца и администратора. Участник и наблюдатель сами по себе такого
 * права не получают (#91). Без назначений остаются общие права линии.
 * Проверки видимости и права правки выполняет вызывающий код.
 *
 * Аналог assertMayChangeTask (records.ts) для типа «Обращение»; задачи не
 * трогает — у них своё правило (админ, постановщик, исполнитель).
 */
import { t } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import type { Role } from '../auth/sessions.js';

export interface TicketHolder { id: number; name: string }
export interface TicketActor { userId: number; role: Role }

const MANAGERS: ReadonlySet<Role> = new Set<Role>(['owner', 'admin']);

/** Почему актору нельзя вести обращение; null — можно. Без базы — для тестов. */
export function ticketHandlerRefusal(holders: readonly TicketHolder[], actor: TicketActor): string | null {
  if (MANAGERS.has(actor.role) || !holders.length) return null;
  if (holders.some((h) => h.id === actor.userId)) return null;
  return t('Обращение ведёт {v0} — попросите передать его вам', { v0: holders.map((h) => h.name).join(', ') });
}

interface HolderRow { typeKey: string; id: number | string | null; name: string | null }

/** Не обращение или вести можно — молча; иначе 403 с именем исполнителя. */
export async function assertMayHandleTicket(recordId: number, actor: TicketActor, db: Db = pool): Promise<void> {
  const rows = (await db.query(
    `SELECT ot.key AS "typeKey", u.id,
            COALESCE(NULLIF(btrim(COALESCE(u.name, '') || ' ' || COALESCE(u.surname, '')), ''), u.login) AS name
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN record_assignees ra ON ra.record_id = r.id AND ra.role = 'assignee'
       LEFT JOIN users u ON u.id = ra.user_id
      WHERE r.id = $1
      ORDER BY u.id`,
    [recordId]
  )).rows as HolderRow[];
  if (rows[0]?.typeKey !== 'ticket') return;
  const holders = rows.filter((r) => r.id != null)
    .map((r) => ({ id: Number(r.id), name: r.name ?? t('Пользователь {v0}', { v0: r.id }) }));
  const refusal = ticketHandlerRefusal(holders, actor);
  if (refusal) throw Object.assign(new Error(refusal), { status: 403 });
}
