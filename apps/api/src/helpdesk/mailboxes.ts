/**
 * Ящики поддержки для экрана «Настройки → Обращения».
 *
 * Ящик подключает сотрудник у себя («Моя почта»), а линией поддержки его
 * делает администратор: письма клиентов в такой ящик становятся обращениями
 * команды (email/support-inbox.ts). Видны все ящики аккаунта — help@ обычно
 * подключён у одного человека, а решает за всю компанию администратор.
 */
import { pool } from '../db.js';

export interface SupportMailbox {
  id: number;
  address: string;
  ownerName: string;
  enabled: boolean;
  supportLine: boolean;
  /** Рабочий ящик: переписка видна команде в карточке контрагента (0279). */
  teamFeed: boolean;
  teamId: number | null;
  lastSuccessAt: string | null;
}

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

export async function listSupportMailboxes(acc: number): Promise<SupportMailbox[]> {
  return (await pool.query(
    `SELECT a.id, a.imap_user AS address,
            COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login) AS "ownerName",
            a.enabled, a.support_line AS "supportLine", a.team_feed AS "teamFeed", a.support_team_id AS "teamId",
            a.last_success_at AS "lastSuccessAt"
       FROM email_imap_accounts a JOIN users u ON u.id = a.user_id
      WHERE a.account_id = $1
      ORDER BY a.support_line DESC, a.imap_user, a.id`,
    [acc]
  )).rows.map((r: SupportMailbox & { id: number | string; teamId: number | string | null }) => ({
    ...r, id: Number(r.id), teamId: r.teamId == null ? null : Number(r.teamId),
  }));
}

export async function setSupportMailbox(
  acc: number, id: number, input: { supportLine: boolean; teamId: number | null }
): Promise<void> {
  if (input.teamId != null) {
    const team = await pool.query('SELECT 1 FROM teams WHERE id = $1 AND account_id = $2', [input.teamId, acc]);
    if (!team.rowCount) throw fail(400, 'Команда не найдена');
  }
  const res = await pool.query(
    `UPDATE email_imap_accounts SET support_line = $3, support_team_id = $4 WHERE id = $1 AND account_id = $2`,
    [id, acc, input.supportLine, input.teamId]
  );
  if (!res.rowCount) throw fail(404, 'Ящик не найден');
}
