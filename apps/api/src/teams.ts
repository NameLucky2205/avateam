import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { t as tr } from '@avateam/shared';

// Команды (рабочие пространства) внутри аккаунта + членство. Видимость записей
// для роли member опирается на эти данные (см. records.ts).

export interface TeamRow {
  id: number;
  name: string;
  isDefault: boolean;
  memberCount: number;
}

/** Id команд пользователя. */
export async function teamIdsOf(userId: number): Promise<number[]> {
  const rows = (await pool.query('SELECT team_id FROM team_members WHERE user_id=$1', [userId])).rows;
  return rows.map((r) => Number(r.team_id));
}

/** Команда по умолчанию аккаунта (или null). */
export async function defaultTeamId(): Promise<number | null> {
  const acc = await accountId();
  const r = (await pool.query('SELECT id FROM teams WHERE account_id=$1 AND is_default LIMIT 1', [acc])).rows[0];
  return r ? Number(r.id) : null;
}

/** Команда для новой записи автора: первая его команда, иначе дефолтная аккаунта. */
export async function teamForNewRecord(userId: number | null): Promise<number | null> {
  if (userId != null) {
    const own = (await pool.query(
      'SELECT team_id FROM team_members WHERE user_id=$1 ORDER BY team_id LIMIT 1', [userId]
    )).rows[0];
    if (own) return Number(own.team_id);
  }
  return defaultTeamId();
}

export async function listTeams(): Promise<TeamRow[]> {
  const acc = await accountId();
  return (await pool.query(
    `SELECT t.id, t.name, t.is_default AS "isDefault",
            (SELECT count(*)::int FROM team_members m WHERE m.team_id = t.id) AS "memberCount"
       FROM teams t WHERE t.account_id=$1 ORDER BY t.is_default DESC, t.name`,
    [acc]
  )).rows;
}

export async function listMembers(teamId: number): Promise<{ id: number; name: string }[]> {
  const acc = await accountId();
  return (await pool.query(
    `SELECT u.id, (u.name || ' ' || u.surname) AS name
       FROM team_members m
       JOIN teams t ON t.id = m.team_id
       JOIN users u ON u.id = m.user_id
      WHERE m.team_id=$1 AND t.account_id=$2 AND u.account_id=$2
      ORDER BY name`,
    [teamId, acc]
  )).rows;
}

const CYR_UPPER = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const CYR_LOWER = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';
/** Регистронезависимая нормализация ASCII + кириллицы независимо от LC_CTYPE базы. */
const sqlLower = (expr: string) =>
  `translate(lower(${expr}), '${CYR_UPPER}', '${CYR_LOWER}')`;

function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: unknown }).code === '23505');
}

function duplicateTeamError(): Error {
  return Object.assign(new Error(tr('Команда с таким названием уже существует')), { status: 409 });
}

export async function createTeam(name: string): Promise<TeamRow> {
  const trimmed = name.trim();
  if (!trimmed) throw Object.assign(new Error(tr('Нужно название команды')), { status: 400 });
  const acc = await accountId();
  const dup = (await pool.query(
    `SELECT 1 FROM teams WHERE account_id=$1 AND ${sqlLower('name')}=${sqlLower('$2')} LIMIT 1`,
    [acc, trimmed],
  )).rowCount;
  if (dup) throw duplicateTeamError();
  try {
    const id = (await pool.query(
      'INSERT INTO teams (account_id, name) VALUES ($1,$2) RETURNING id', [acc, trimmed]
    )).rows[0].id as number;
    return { id, name: trimmed, isDefault: false, memberCount: 0 };
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicateTeamError();
    throw err;
  }
}

export async function renameTeam(teamId: number, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw Object.assign(new Error(tr('Нужно название команды')), { status: 400 });
  const acc = await accountId();
  const dup = (await pool.query(
    `SELECT 1 FROM teams WHERE account_id=$1 AND ${sqlLower('name')}=${sqlLower('$2')} AND id<>$3 LIMIT 1`,
    [acc, trimmed, teamId],
  )).rowCount;
  if (dup) throw duplicateTeamError();
  try {
    const res = await pool.query(
      'UPDATE teams SET name=$1 WHERE id=$2 AND account_id=$3 RETURNING id',
      [trimmed, teamId, acc],
    );
    if ((res.rowCount ?? res.rows?.length ?? 0) === 0) {
      throw Object.assign(new Error(tr('Команда не найдена')), { status: 404 });
    }
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicateTeamError();
    throw err;
  }
}

/** Удалить команду. Дефолтную удалять нельзя. Записи команды осиротеют (team_id=NULL). */
export async function deleteTeam(teamId: number): Promise<void> {
  const acc = await accountId();
  const t = (await pool.query('SELECT is_default FROM teams WHERE id=$1 AND account_id=$2', [teamId, acc])).rows[0];
  if (!t) throw Object.assign(new Error('Команда не найдена'), { status: 404 });
  if (t.is_default) throw Object.assign(new Error('Нельзя удалить команду по умолчанию'), { status: 400 });

  // Записи расформированной команды переезжают в команду по умолчанию, а НЕ
  // обнуляются. С team_id = NULL они пропадали из виду у member'ов: тот видит
  // записи своих команд либо те, где он автор/исполнитель, — и запись без
  // команды и без автора не показывалась никому, кроме owner/admin.
  // Команда по умолчанию есть всегда (миграция 0083) и включает всех людей.
  await pool.query(
    `UPDATE records r SET team_id = t.id
       FROM teams t
      WHERE r.account_id = $1 AND t.account_id = $1 AND t.is_default AND r.team_id = $2`,
    [acc, teamId]
  );
  await pool.query('DELETE FROM teams WHERE id=$1 AND account_id=$2', [teamId, acc]);
}

/**
 * Добавить сотрудника в команду.
 *
 * Существование команды и сотрудника проверяем заранее: иначе нарушение
 * внешнего ключа уходило человеку пятисоткой с именем ограничения
 * («team_members_user_id_fkey»), из которой непонятно ни что не так, ни что
 * делать. Заодно не даём положить в команду чужого сотрудника.
 */
export async function addMember(teamId: number, userId: number): Promise<void> {
  const acc = await accountId();
  const team = (await pool.query(
    'SELECT 1 FROM teams WHERE id=$1 AND account_id=$2', [teamId, acc]
  )).rowCount;
  if (!team) throw Object.assign(new Error('Команда не найдена'), { status: 404 });

  const user = (await pool.query(
    'SELECT 1 FROM users WHERE id=$1 AND account_id=$2', [userId, acc]
  )).rowCount;
  if (!user) throw Object.assign(new Error(tr('Сотрудник не найден: {v0}', { v0: userId })), { status: 400 });

  await pool.query(
    'INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [teamId, userId]
  );
}

export async function removeMember(teamId: number, userId: number): Promise<void> {
  const acc = await accountId();
  await pool.query(
    `DELETE FROM team_members
      WHERE team_id=$1 AND user_id=$2
        AND team_id IN (SELECT id FROM teams WHERE account_id=$3)
        AND user_id IN (SELECT id FROM users WHERE account_id=$3)`,
    [teamId, userId, acc]
  );
}
